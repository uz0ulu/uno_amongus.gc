#!/usr/bin/env bash
# SpiteDeck Azure provisioning. BILLABLE: creates the resources listed below.
# Run in Azure Cloud Shell after preflight.sh has passed:
#   bash deploy/azure/provision.sh
# It shows the plan and the estimated cost, and creates nothing unless you type
# CREATE. Safe to rerun: existing resources are kept, not recreated.
# It never touches Railway.
set -euo pipefail

ENV=~/spitedeck.env
[ -f "$ENV" ] || { echo "Run deploy/azure/preflight.sh first (it writes $ENV)."; exit 1; }
# shellcheck disable=SC1090
. "$ENV"
HERE=$(cd "$(dirname "$0")" && pwd)
[ "$(az account show --query id -o tsv)" = "$SUB" ] || { echo "Logged in to a different subscription than preflight used."; exit 1; }

if git -C "$HERE" rev-parse --git-dir >/dev/null 2>&1; then
  git -C "$HERE" fetch -q origin main || true
  if [ "$(git -C "$HERE" rev-parse HEAD)" != "$(git -C "$HERE" rev-parse origin/main 2>/dev/null || echo x)" ]; then
    echo "This checkout is not the latest main. Run: git -C \"$HERE\" pull --ff-only"; exit 1
  fi
  REV=$(git -C "$HERE" rev-parse --short HEAD)
else REV=unknown; fi

BUDGET=${BUDGET:-$(awk -v t="$EST_TOTAL" 'BEGIN{printf "%d", t+1.999}')}
cat <<EOF

SpiteDeck production on Azure: plan (from $ENV, checkout $REV)
  Subscription         $SUB
  Region               $LOC
  Resource group       $RG
  VM                   $VM, $VM_SIZE ($VM_ARCH), Ubuntu 24.04 LTS, security: $SECURITY_TYPE
  Disks                OS 30 GB + data 4 GB, $DISK_SKU (data disk kept if the VM is deleted)
  Public IP            Standard static IPv4, hostname https://$HOST
  Network              NSG allows only 80/tcp, 443/tcp, 443/udp inbound (no SSH port)
  Backups              storage account $SA (Cool, no shared keys, no public access,
                       7-day soft delete, 30-day expiry); VM writes with its managed identity
  Image                ghcr.io/uz0ulu/spitedeck:main (auto-updates every 2 min, health-checked)
  Cost alerts          monthly budget \$$BUDGET: email at 50%, 80%, 100% actual and 100% forecast

  Estimated cost       about \$$EST_TOTAL/month at list price
                       about \$$EST_IF_FREE_VM/month if the VM is covered by the free 750 h
  Spending limit is On: Azure stops resources rather than billing past your credit.
  Railway is not changed.

EOF
read -r -p "Type CREATE to create these billable resources: " ANSWER
[ "$ANSWER" = CREATE ] || { echo "Cancelled. Nothing was created."; exit 1; }
read -r -p "Email for cost alerts: " EMAIL
[[ "$EMAIL" == *@*.* ]] || { echo "That doesn't look like an email address. Cancelled before creating anything."; exit 1; }

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
TAGS="app=spitedeck"

step "Resource group"
az group create -n "$RG" -l "$LOC" --tags $TAGS -o none

step "Network security group (80/443 only)"
az network nsg create -g "$RG" -n spitedeck-nsg -l "$LOC" --tags $TAGS -o none
az network nsg rule create -g "$RG" --nsg-name spitedeck-nsg -n allow-web-tcp --priority 100 \
  --direction Inbound --access Allow --protocol Tcp --source-address-prefixes Internet \
  --destination-port-ranges 80 443 -o none
az network nsg rule create -g "$RG" --nsg-name spitedeck-nsg -n allow-web-udp --priority 110 \
  --direction Inbound --access Allow --protocol Udp --source-address-prefixes Internet \
  --destination-port-ranges 443 -o none

step "Virtual network"
if ! az network vnet show -g "$RG" -n spitedeck-vnet -o none 2>/dev/null; then
  az network vnet create -g "$RG" -n spitedeck-vnet -l "$LOC" --address-prefix 10.20.0.0/16 \
    --subnet-name app --subnet-prefix 10.20.1.0/24 --network-security-group spitedeck-nsg --tags $TAGS -o none
fi

step "Static public IP and hostname $HOST"
if ! az network public-ip show -g "$RG" -n spitedeck-ip -o none 2>/dev/null; then
  az network public-ip create -g "$RG" -n spitedeck-ip -l "$LOC" --sku Standard --allocation-method Static \
    --version IPv4 --dns-name "$DNS" --tags $TAGS -o none
fi
echo "  IP: $(az network public-ip show -g "$RG" -n spitedeck-ip --query ipAddress -o tsv)"

step "Backup storage account $SA"
if ! az storage account show -g "$RG" -n "$SA" -o none 2>/dev/null; then
  az storage account create -g "$RG" -n "$SA" -l "$LOC" --sku Standard_LRS --kind StorageV2 \
    --access-tier Cool --https-only true --min-tls-version TLS1_2 \
    --allow-blob-public-access false --allow-shared-key-access false --tags $TAGS -o none
fi
az storage container-rm show --storage-account "$SA" -n backups -o none 2>/dev/null \
  || az storage container-rm create --storage-account "$SA" -n backups -o none
az storage account blob-service-properties update -g "$RG" -n "$SA" \
  --enable-delete-retention true --delete-retention-days 7 -o none
az storage account management-policy create -g "$RG" --account-name "$SA" -o none --policy \
  '{"rules":[{"enabled":true,"name":"expire-backups","type":"Lifecycle","definition":{"filters":{"blobTypes":["blockBlob"],"prefixMatch":["backups/"]},"actions":{"baseBlob":{"delete":{"daysAfterModificationGreaterThan":30}}}}}]}'
BACKUPS_SCOPE=$(az storage account show -g "$RG" -n "$SA" --query id -o tsv)/blobServices/default/containers/backups

step "VM $VM ($VM_SIZE)"
if az vm show -g "$RG" -n "$VM" -o none 2>/dev/null; then
  echo "  already exists; not recreating"
else
  CI=$(mktemp)
  sed -e "s/__SITE_HOST__/$HOST/" -e "s/__BACKUP_ACCOUNT__/$SA/" "$HERE/cloud-init.yaml" > "$CI"
  if grep -n "__SITE_HOST__\|__BACKUP_ACCOUNT__" "$CI"; then echo "placeholder left in cloud-init"; exit 1; fi
  az vm create -g "$RG" -n "$VM" -l "$LOC" --size "$VM_SIZE" --image "$VM_IMAGE" \
    --security-type "$SECURITY_TYPE" \
    --admin-username spitedeck --generate-ssh-keys \
    --vnet-name spitedeck-vnet --subnet app --nsg "" --public-ip-address spitedeck-ip \
    --os-disk-name spitedeck-os --os-disk-size-gb 30 --storage-sku "os=$DISK_SKU" "0=$DISK_SKU" \
    --data-disk-sizes-gb 4 --data-disk-caching ReadWrite \
    --os-disk-delete-option Delete --data-disk-delete-option Detach \
    --assign-identity "[system]" --role "Storage Blob Data Contributor" --scope "$BACKUPS_SCOPE" \
    --custom-data "$CI" --tags $TAGS -o table
  rm -f "$CI"
fi

step "Cost alerts (budget \$$BUDGET/month)"
START=$(date -u +%Y-%m-01)
N() { printf '"%s":{"enabled":true,"operator":"GreaterThan","threshold":%s,"contactEmails":["%s"],"thresholdType":"%s"}' "$1" "$2" "$EMAIL" "$3"; }
BODY=$(printf '{"properties":{"category":"Cost","amount":%s,"timeGrain":"Monthly","timePeriod":{"startDate":"%sT00:00:00Z","endDate":"2027-12-31T00:00:00Z"},"notifications":{%s,%s,%s,%s}}}' \
  "$BUDGET" "$START" "$(N actual50 50 Actual)" "$(N actual80 80 Actual)" "$(N actual100 100 Actual)" "$(N forecast100 100 Forecasted)")
az rest --method put -o none \
  --url "https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Consumption/budgets/spitedeck-monthly?api-version=2023-05-01" \
  --body "$BODY"
az rest --method get \
  --url "https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Consumption/budgets/spitedeck-monthly?api-version=2023-05-01" \
  --query "{budget:name, amount:properties.amount, alerts:length(properties.notifications)}" -o table

step "Waiting for first boot, HTTPS certificate and health check (up to 15 min)"
for i in $(seq 1 90); do
  if curl -sf -m 5 "https://$HOST/healthz" >/dev/null 2>&1; then echo "  https://$HOST/healthz OK"; break; fi
  [ "$i" = 90 ] && { echo "  not healthy yet; check: bash deploy/azure/verify.sh status"; exit 1; }
  sleep 10
done

cat <<EOF

DONE. SpiteDeck is running at https://$HOST
Railway is unchanged and still serving production.
Next: bash deploy/azure/verify.sh all    (backups off-VM, no-disk guard, restarts)
EOF
