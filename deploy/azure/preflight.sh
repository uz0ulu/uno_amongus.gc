#!/usr/bin/env bash
# SpiteDeck Azure preflight. READ-ONLY: creates nothing and costs nothing.
# Run in Azure Cloud Shell (Bash):   bash deploy/azure/preflight.sh
# Checks region, VM size availability, vCPU and public IP quotas, the hostname,
# resource providers and live list prices; picks the VM size; writes the plan
# to ~/spitedeck.env for provision.sh.
set -uo pipefail

LOC=${LOC:-westus}
DNS=${DNS:-spitedeck}
RG=${RG:-spitedeck-prod}
FAIL=0
pass() { printf '  \033[32mOK\033[0m    %s\n' "$*"; }
warn() { printf '  \033[33mNOTE\033[0m  %s\n' "$*"; }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$*"; FAIL=1; }

SUB=$(az account show --query id -o tsv) || { echo "Not logged in to Azure CLI"; exit 1; }
echo "== Subscription"
echo "  $(az account show --query name -o tsv)"
read -r OFFER LIMIT < <(az rest --method get --url "https://management.azure.com/subscriptions/$SUB?api-version=2022-12-01" \
  --query "[subscriptionPolicies.quotaId, subscriptionPolicies.spendingLimit]" -o tsv | tr '\n' ' ')
case "$OFFER" in AzureForStudents*) pass "offer: $OFFER";; *) warn "offer: $OFFER (expected AzureForStudents_*)";; esac
[ "$LIMIT" = "On" ] && pass "spending limit: On (Azure cannot bill past your credit)" || warn "spending limit: $LIMIT"

echo "== Region: $LOC"
ALLOWED=$(az policy assignment list --query "[].parameters.listOfAllowedLocations.value[]" -o tsv 2>/dev/null | sort -u | tr '\n' ' ')
if [ -z "$ALLOWED" ]; then warn "no allowed-locations policy found to check against"
elif [[ " $ALLOWED " == *" $LOC "* ]]; then pass "$LOC is in the allowed regions ($ALLOWED)"
else fail "$LOC is not allowed; allowed: $ALLOWED"; fi

echo "== Resource providers"
for p in Microsoft.Compute Microsoft.Network Microsoft.Storage Microsoft.Consumption; do
  s=$(az provider show -n "$p" --query registrationState -o tsv 2>/dev/null)
  [ "$s" = Registered ] && pass "$p" || fail "$p is '$s'. Fix (free): az provider register -n $p --wait"
done

echo "== VM sizes (order of preference)"
SKUS=$(az vm list-skus -l "$LOC" --resource-type virtualMachines --all \
  --query "[?name=='Standard_B2ats_v2' || name=='Standard_B2pts_v2' || name=='Standard_B1s'].{name:name, r:restrictions}" -o json)
USAGE=$(az vm list-usage -l "$LOC" -o json)
quota_free() { jq -r --arg f "$1" '[.[] | select(.name.value==$f) | (.limit|tonumber) - (.currentValue|tonumber)][0] // 0' <<<"$USAGE"; }
CORES_FREE=$(quota_free cores)
echo "  regional vCPU quota free: $CORES_FREE"
CHOSEN=""
for row in "Standard_B2ats_v2 standardBasv2Family 2 x64" "Standard_B2pts_v2 standardBpsv2Family 2 arm64" "Standard_B1s standardBSFamily 1 x64"; do
  read -r SIZE FAMILY NEED ARCH <<<"$row"
  FOUND=$(jq -r --arg n "$SIZE" '[.[] | select(.name==$n)] | length' <<<"$SKUS")
  LOCBLOCK=$(jq -r --arg n "$SIZE" '[.[] | select(.name==$n) | .r[]? | select(.type=="Location") | .reasonCode] | join(",")' <<<"$SKUS")
  ZONEBLOCK=$(jq -r --arg n "$SIZE" '[.[] | select(.name==$n) | .r[]? | select(.type=="Zone") | .reasonCode] | join(",")' <<<"$SKUS")
  FREE=$(quota_free "$FAMILY")
  if [ "$FOUND" = 0 ]; then warn "$SIZE: not offered in $LOC"; continue; fi
  if [ -n "$LOCBLOCK" ]; then warn "$SIZE: restricted for this subscription in $LOC ($LOCBLOCK)"; continue; fi
  [ -n "$ZONEBLOCK" ] && warn "$SIZE: some zones restricted ($ZONEBLOCK); fine, the VM is not pinned to a zone"
  if [ "$FREE" -lt "$NEED" ] || [ "$CORES_FREE" -lt "$NEED" ]; then
    warn "$SIZE ($ARCH): available, but quota too low ($FAMILY free: $FREE, regional free: $CORES_FREE, needs $NEED)"; continue
  fi
  pass "$SIZE ($ARCH): available; $FAMILY quota free: $FREE (needs $NEED)"
  [ -z "$CHOSEN" ] && CHOSEN=$SIZE && CHOSEN_ARCH=$ARCH
done
if [ -z "$CHOSEN" ]; then fail "no suitable VM size with quota in $LOC"; else pass "chosen size: $CHOSEN ($CHOSEN_ARCH)"; fi

echo "== Public IP quota"
NETUSE=$(az network list-usages -l "$LOC" -o json)
IPFREE=$(jq -r '[.[] | select(.name.value=="StandardPublicIPAddresses" or .name.value=="PublicIPAddresses") | (.limit|tonumber) - (.currentValue|tonumber)] | min // 0' <<<"$NETUSE")
[ "$IPFREE" -ge 1 ] && pass "public IPv4 addresses free: $IPFREE (needs 1)" || fail "no public IP quota left"

echo "== Hostname"
HOST=$DNS.$LOC.cloudapp.azure.com
EXISTING=$(az network public-ip show -g "$RG" -n spitedeck-ip --query dnsSettings.fqdn -o tsv 2>/dev/null || true)
if [ "$EXISTING" = "$HOST" ]; then pass "$HOST already belongs to your spitedeck-ip"
else
  AVAIL=$(az rest --method get --url "https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Network/locations/$LOC/CheckDnsNameAvailability?domainNameLabel=$DNS&api-version=2024-05-01" --query available -o tsv)
  [ "$AVAIL" = true ] && pass "$HOST is available" || fail "$HOST is taken. Rerun with another label, e.g. DNS=spitedeck-game bash deploy/azure/preflight.sh"
fi

echo "== Container image"
T=$(curl -s "https://ghcr.io/token?scope=repository:uz0ulu/spitedeck:pull" | jq -r .token)
PLAT=$(curl -s -H "Authorization: Bearer $T" -H "Accept: application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.index.v1+json" \
  https://ghcr.io/v2/uz0ulu/spitedeck/manifests/main | jq -r '[.manifests[]?.platform | "\(.os)/\(.architecture)"] | join(" ")')
[[ "$PLAT" == *linux/amd64* && "$PLAT" == *linux/arm64* ]] && pass "ghcr.io/uz0ulu/spitedeck:main is public ($PLAT)" || fail "image not pullable anonymously (got: '$PLAT')"

echo "== Live list prices in $LOC (USD per month)"
price() { curl -s -G https://prices.azure.com/api/retail/prices --data-urlencode "\$filter=armRegionName eq '$LOC' and priceType eq 'Consumption' and $1" \
  | jq -r "[.Items[] | select((.productName|test(\"Windows|Cloud Services\"))|not) | select(.skuName|test(\"Spot|Low\")|not)] | .[0].retailPrice // empty"; }
VMH=$(price "serviceName eq 'Virtual Machines' and armSkuName eq '${CHOSEN:-Standard_B2ats_v2}'")
E4=$(price "serviceName eq 'Storage' and meterName eq 'E4 LRS Disk'")
E1=$(price "serviceName eq 'Storage' and meterName eq 'E1 LRS Disk'")
IPH=$(price "serviceName eq 'Virtual Network' and meterName eq 'Standard IPv4 Static Public IP'")
BLOB=$(price "serviceName eq 'Storage' and productName eq 'General Block Blob v2' and meterName eq 'Cool LRS Data Stored'")
SNAP=$(price "serviceName eq 'Storage' and productName eq 'Standard HDD Managed Disks' and meterName eq 'LRS Snapshots'")
read -r VMM IPM EXTRA TOTAL FREEVM E4 E1 < <(awk -v v="$VMH" -v e4="$E4" -v e1="$E1" -v ip="$IPH" -v b="$BLOB" -v s="$SNAP" 'BEGIN{
  vm=v*730; ipm=ip*730; extra=b*1+s*1; t=vm+e4+e1+ipm+extra; printf "%.2f %.2f %.2f %.2f %.2f %.2f %.2f\n", vm, ipm, extra, t, t-vm, e4, e1 }')
printf '  %-44s %8s\n' "VM ${CHOSEN:-?} (730 h)" "\$$VMM" "OS disk, Standard SSD E4 32 GB" "\$$E4" "Data disk, Standard SSD E1 4 GB" "\$$E1" \
  "Static Standard IPv4 public IP" "\$$IPM" "Backups (~1 GB blob + ~1 GB snapshot, upper bound)" "\$$EXTRA" \
  "TOTAL at list price" "\$$TOTAL" "TOTAL if the VM is covered by the free 750 h" "\$$FREEVM"
echo "  Outbound traffic: first 100 GB/month free; a card game uses far less."

echo
echo "== Free services (cannot be read by the CLI)"
echo "  Portal > search 'Free services': check whether these rows are listed for you:"
echo "  Linux Virtual Machines ($CHOSEN), Managed Disks, Public IP addresses, Bandwidth."

if [ "$FAIL" = 0 ] && [ -n "$CHOSEN" ]; then
  if [ "$CHOSEN_ARCH" = arm64 ]; then IMG=Canonical:ubuntu-24_04-lts:server-arm64:latest; SEC=Standard
  else IMG=Canonical:ubuntu-24_04-lts:server:latest; SEC=TrustedLaunch; fi
  cat > ~/spitedeck.env <<EOF
# Written by preflight.sh on $(date -u +%FT%TZ)
RG=$RG
LOC=$LOC
DNS=$DNS
HOST=$HOST
SUB=$SUB
VM=spitedeck-vm
VM_SIZE=$CHOSEN
VM_ARCH=$CHOSEN_ARCH
VM_IMAGE=$IMG
SECURITY_TYPE=$SEC
DISK_SKU=StandardSSD_LRS
SA=spitedeck$(echo "$SUB" | tr -d - | cut -c1-12)
EST_TOTAL=$TOTAL
EST_IF_FREE_VM=$FREEVM
EOF
  echo
  echo "PREFLIGHT PASSED. Plan saved to ~/spitedeck.env:"; sed 's/^/  /' ~/spitedeck.env
  echo "Nothing was created. To create the resources after approving the cost: bash deploy/azure/provision.sh"
else
  echo; echo "PREFLIGHT FAILED: fix the FAIL lines above. Nothing was created."; exit 1
fi
