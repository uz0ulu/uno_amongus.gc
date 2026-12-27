# SpiteDeck on Azure: runbook

Run each step in **Azure Cloud Shell (Bash)**. Steps 1 and 2 create nothing
billable. Step 3 is the first one that costs money.

## Quick path (scripts)

```bash
git clone https://github.com/uz0ulu/uno_amongus.gc ~/spitedeck-src && cd ~/spitedeck-src
bash deploy/azure/preflight.sh     # read-only: region, sizes, quotas, hostname, image, live prices
bash deploy/azure/provision.sh     # billable: shows plan + cost, creates only if you type CREATE
bash deploy/azure/verify.sh all    # status, multiplayer, restarts, off-VM backup, no-disk guard
```

`preflight.sh` picks the first size that is available with quota, in order
B2ats_v2 (AMD), B2pts_v2 (ARM), B1s, and saves the plan in `~/spitedeck.env`.
The sections below are the same steps by hand.

```
GitHub push to main ─▶ Actions: typecheck, tests, build Dockerfile.railway
                        └▶ ghcr.io/uz0ulu/spitedeck:main
Azure VM (Ubuntu 24.04, B2ats_v2)
  spitedeck-update.timer (every 2 min) pulls :main, health-checks, rolls back if unhealthy
  Caddy :80/:443 (Let's Encrypt) ─▶ app :8080 (Socket.IO / WebSockets)
  /mnt/spitedeck (separate managed data disk): data/ (SQLite), caddy/ (certs), backups/
  nightly SQLite backup ─▶ Azure Blob Storage (separate storage account, 30 days)
                          + local copy on the data disk (7 days)
  Docker cannot start unless the data disk is mounted (see cloud-init.yaml header)
NSG: only 80/tcp, 443/tcp, 443/udp inbound. No SSH port; admin via `az vm run-command`.
```

## 0. Variables (paste at the start of every Cloud Shell session)

```bash
RG=spitedeck-prod
LOC=westus          # allowed for this subscription: mexicocentral, denmarkeast, belgiumcentral, germanywestcentral, westus
DNS=spitedeck
HOST=$DNS.$LOC.cloudapp.azure.com
SUB=$(az account show --query id -o tsv)
VM=spitedeck-vm
SA=spitedeck$(echo $SUB | tr -d - | cut -c1-12)   # backup storage account (same name every session)
```

## 1. Read-only checks (no cost)

```bash
# Subscription and offer (Azure for Students shows quotaId AzureForStudents_...)
az account show --query "{name:name, state:state, user:user.type}" -o table
az rest --method get --url "https://management.azure.com/subscriptions/$SUB?api-version=2022-12-01" \
  --query "{offer:subscriptionPolicies.quotaId, spendingLimit:subscriptionPolicies.spendingLimit}" -o table

# Regions your subscription is allowed to use
az policy assignment list --query "[].{policy:displayName, allowed:parameters.listOfAllowedLocations.value}" -o json

# Is B2ats_v2 offered in this region for you? Also shows the fallback sizes.
# An empty "restrictions" column means you can create it.
az vm list-skus -l $LOC --resource-type virtualMachines --all \
  --query "[?name=='Standard_B2ats_v2' || name=='Standard_B2pts_v2' || name=='Standard_B1s'].{size:name, restrictions:join(',', restrictions[].reasonCode)}" -o table

# vCPU quota (each size needs 2 free, B1s needs 1): Basv2 = B2ats_v2 (AMD), Bpsv2 = B2pts_v2 (ARM), BS = B1s; plus the regional total
az vm list-usage -l $LOC --query "[?name.value=='standardBasv2Family' || name.value=='standardBpsv2Family' || name.value=='standardBSFamily' || name.value=='cores'].{quota:localName, used:currentValue, limit:limit}" -o table

# Public IP quota (needs 1 Standard IPv4)
az network list-usages -l $LOC --query "[?contains(name.value,'PublicIPAddresses')].{quota:localName, used:currentValue, limit:limit}" -o table

# Is the hostname free?
az rest --method get --url "https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Network/locations/$LOC/CheckDnsNameAvailability?domainNameLabel=$DNS&api-version=2024-05-01"

# Resource providers needed
for p in Microsoft.Compute Microsoft.Network Microsoft.Storage Microsoft.Consumption; do echo "$p: $(az provider show -n $p --query registrationState -o tsv)"; done

# Live list prices for this region (USD per month, 730 h)
for f in "serviceName eq 'Virtual Machines' and (armSkuName eq 'Standard_B2ats_v2' or armSkuName eq 'Standard_B2pts_v2' or armSkuName eq 'Standard_B1s')" \
         "serviceName eq 'Storage' and (skuName eq 'E1 LRS' or skuName eq 'E4 LRS' or skuName eq 'P6 LRS') and meterName ne 'E1 LRS Disk Mount' and meterName ne 'E4 LRS Disk Mount' and meterName ne 'P6 LRS Disk Mount'" \
         "serviceName eq 'Virtual Network' and meterName eq 'Standard IPv4 Static Public IP'"; do
  curl -s -G https://prices.azure.com/api/retail/prices --data-urlencode "\$filter=$f and armRegionName eq '$LOC' and priceType eq 'Consumption'" \
  | jq -r '.Items[] | select((.productName|test("Windows|Cloud Services"))|not) | select(.skuName|test("Spot|Low")|not) | select(.unitOfMeasure|test("Hour|Month")) | "\(.productName) | \(.skuName) | \(.meterName) | $\(if .unitOfMeasure=="1 Hour" then (.retailPrice*730*100|round/100) else .retailPrice end)/mo"'
done
```

Then, in the Azure portal, search **Free services**. It lists the free
12-month allowances this subscription is actually eligible for. Note
whether these rows appear: Linux Virtual Machines (B2ats v2, B2pts v2, B1s), Managed Disks
(and which type), Bandwidth, Public IP addresses, Snapshots.

## 2. First image build (no Azure cost)

1. Commit and push `.github/workflows/deploy.yml`, `deploy/azure/` and `deploy/smoke/` to `main`.
2. GitHub → Actions → **Build and publish**: wait for all jobs to pass. Each
   architecture (amd64 on `ubuntu-24.04`, arm64 on the native `ubuntu-24.04-arm`
   runner) builds the production image, starts it, and runs
   `deploy/smoke/image-smoke.mjs`: multiplayer over WebSockets, chat, timers,
   then a container restart that must keep the seat, hand and chat. Only if
   both pass is `:main` published, as one multi-arch tag of those same images.
3. GitHub → your profile → Packages → **spitedeck** → Package settings →
   Change visibility → **Public** (one time; the VM pulls without a password).
4. Check from Cloud Shell that it can be pulled without a password (should list `main`):

   ```bash
   T=$(curl -s "https://ghcr.io/token?scope=repository:uz0ulu/spitedeck:pull" | jq -r .token)
   curl -s -H "Authorization: Bearer $T" https://ghcr.io/v2/uz0ulu/spitedeck/tags/list
   ```

## 3. Provision (billable: approve the cost first)

```bash
az group create -n $RG -l $LOC --tags app=spitedeck

az network nsg create -g $RG -n spitedeck-nsg
az network nsg rule create -g $RG --nsg-name spitedeck-nsg -n allow-web-tcp --priority 100 \
  --direction Inbound --access Allow --protocol Tcp --destination-port-ranges 80 443
az network nsg rule create -g $RG --nsg-name spitedeck-nsg -n allow-web-udp --priority 110 \
  --direction Inbound --access Allow --protocol Udp --destination-port-ranges 443

az network vnet create -g $RG -n spitedeck-vnet --address-prefix 10.20.0.0/16 \
  --subnet-name app --subnet-prefix 10.20.1.0/24 --network-security-group spitedeck-nsg

az network public-ip create -g $RG -n spitedeck-ip --sku Standard --allocation-method Static \
  --version IPv4 --dns-name $DNS

# Off-VM backup storage: its own storage account, no keys (identity-only access),
# no public blobs, 7-day soft delete, backups deleted after 30 days.
az storage account create -g $RG -n $SA -l $LOC --sku Standard_LRS --kind StorageV2 \
  --access-tier Cool --https-only true --min-tls-version TLS1_2 \
  --allow-blob-public-access false --allow-shared-key-access false --tags app=spitedeck
az storage container-rm create --storage-account $SA -n backups
az storage account blob-service-properties update -g $RG -n $SA \
  --enable-delete-retention true --delete-retention-days 7
az storage account management-policy create -g $RG --account-name $SA --policy '{"rules":[{"enabled":true,"name":"expire-backups","type":"Lifecycle","definition":{"filters":{"blobTypes":["blockBlob"],"prefixMatch":["backups/"]},"actions":{"baseBlob":{"delete":{"daysAfterModificationGreaterThan":30}}}}}]}'
BACKUPS_SCOPE=$(az storage account show -g $RG -n $SA --query id -o tsv)/blobServices/default/containers/backups

rm -rf ~/spitedeck-src && git clone --depth 1 https://github.com/uz0ulu/uno_amongus.gc ~/spitedeck-src
sed -e "s/__SITE_HOST__/$HOST/" -e "s/__BACKUP_ACCOUNT__/$SA/" \
  ~/spitedeck-src/deploy/azure/cloud-init.yaml > ~/spitedeck-cloud-init.yaml
grep -nE "$HOST|BACKUP_ACCOUNT=" ~/spitedeck-cloud-init.yaml

# VM size: pick ONE pair, from the size step 1 showed as unrestricted with quota.
# The published image is multi-arch (amd64 + arm64), so any of these runs it.
VM_SIZE=Standard_B2ats_v2; VM_IMAGE=Canonical:ubuntu-24_04-lts:server:latest        # AMD, 2 vCPU, 1 GiB (first choice)
# VM_SIZE=Standard_B2pts_v2; VM_IMAGE=Canonical:ubuntu-24_04-lts:server-arm64:latest # ARM, 2 vCPU, 1 GiB
# VM_SIZE=Standard_B1s;      VM_IMAGE=Canonical:ubuntu-24_04-lts:server:latest      # Intel/AMD, 1 vCPU, 1 GiB

# DISK_SKU: StandardSSD_LRS, or Premium_LRS if step 1 showed P6 disks as free.
DISK_SKU=StandardSSD_LRS
az vm create -g $RG -n $VM --size $VM_SIZE \
  --image $VM_IMAGE \
  --admin-username spitedeck --generate-ssh-keys \
  --vnet-name spitedeck-vnet --subnet app --nsg "" --public-ip-address spitedeck-ip \
  --os-disk-size-gb 30 --storage-sku os=$DISK_SKU 0=$DISK_SKU \
  --data-disk-sizes-gb 4 --data-disk-caching ReadWrite \
  --os-disk-delete-option Delete --data-disk-delete-option Detach \
  --assign-identity [system] --role "Storage Blob Data Contributor" --scope $BACKUPS_SCOPE \
  --custom-data ~/spitedeck-cloud-init.yaml --tags app=spitedeck
```

Wait 3–5 minutes for first boot, then check:

```bash
run() { az vm run-command invoke -g $RG -n $VM --command-id RunShellScript --scripts "$1" --query "value[0].message" -o tsv; }
run "cloud-init status --long; findmnt /mnt/spitedeck; ls -A /mnt/spitedeck/data; docker ps; systemctl list-timers 'spitedeck*' --no-pager"
curl -s https://$HOST/healthz
```

### 3a. Verify the backups leave the VM

```bash
run "systemctl start spitedeck-backup.service; journalctl -u spitedeck-backup -n 5 --no-pager"
# List the uploaded backups from Cloud Shell (uses your Azure login, not a key)
az role assignment create --assignee $(az ad signed-in-user show --query id -o tsv) \
  --role "Storage Blob Data Reader" --scope $BACKUPS_SCOPE   # once, lets you list/download
az storage blob list --account-name $SA -c backups --auth-mode login --query "[].{name:name,size:properties.contentLength}" -o table
```

(If the first run says 403, the role assignment is still spreading. Wait two minutes and retry.)

### 3b. Verify the game cannot start without its data disk

This detaches the data disk, reboots, checks that nothing is serving, then
puts the disk back. Do it before migrating real data.

```bash
DISK=$(az vm show -g $RG -n $VM --query "storageProfile.dataDisks[0].name" -o tsv)
az vm disk detach -g $RG --vm-name $VM -n $DISK
az vm restart -g $RG -n $VM
sleep 90
run "systemctl is-active mnt-spitedeck.mount docker.service spitedeck.service; docker ps 2>&1 | head -3; ls -A /mnt/spitedeck"
curl -s -m 10 -o /dev/null -w "site: %{http_code}\n" https://$HOST/healthz   # expect 000 (nothing listening)
az vm disk attach -g $RG --vm-name $VM -n $DISK --lun 0 --caching ReadWrite
az vm restart -g $RG -n $VM
sleep 90
run "systemctl is-active mnt-spitedeck.mount docker.service spitedeck.service; ls -A /mnt/spitedeck/data"
curl -s https://$HOST/healthz
```

Expected: with the disk detached the mount, Docker and SpiteDeck are all
`inactive`/`failed` and `/mnt/spitedeck` is empty; after re-attaching,
all `active` and the marker file and database are back.

## 4. Cost alerts

Set your email in the variable yourself:

```bash
EMAIL=you@example.com
START=$(date -u +%Y-%m-01)
az rest --method put \
  --url "https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Consumption/budgets/spitedeck-monthly?api-version=2023-05-01" \
  --body "{\"properties\":{\"category\":\"Cost\",\"amount\":10,\"timeGrain\":\"Monthly\",
    \"timePeriod\":{\"startDate\":\"${START}T00:00:00Z\",\"endDate\":\"2027-12-31T00:00:00Z\"},
    \"notifications\":{
      \"actual50\":{\"enabled\":true,\"operator\":\"GreaterThan\",\"threshold\":50,\"contactEmails\":[\"$EMAIL\"],\"thresholdType\":\"Actual\"},
      \"actual80\":{\"enabled\":true,\"operator\":\"GreaterThan\",\"threshold\":80,\"contactEmails\":[\"$EMAIL\"],\"thresholdType\":\"Actual\"},
      \"actual100\":{\"enabled\":true,\"operator\":\"GreaterThan\",\"threshold\":100,\"contactEmails\":[\"$EMAIL\"],\"thresholdType\":\"Actual\"},
      \"forecast100\":{\"enabled\":true,\"operator\":\"GreaterThan\",\"threshold\":100,\"contactEmails\":[\"$EMAIL\"],\"thresholdType\":\"Forecasted\"}}}}"
az consumption budget list -o table
```

## Day-to-day

```bash
# Logs
az vm run-command invoke -g $RG -n $VM --command-id RunShellScript --scripts \
  "cd /opt/spitedeck && docker compose -p spitedeck logs --tail 80 app; journalctl -u spitedeck-update --since -1h --no-pager | tail -20" \
  --query "value[0].message" -o tsv
# Deploy now instead of waiting up to 2 minutes
az vm run-command invoke -g $RG -n $VM --command-id RunShellScript --scripts "/usr/local/bin/spitedeck-update" --query "value[0].message" -o tsv
# Backup now / list backups
az vm run-command invoke -g $RG -n $VM --command-id RunShellScript --scripts "/usr/local/bin/spitedeck-backup; ls -lh /mnt/spitedeck/backups" --query "value[0].message" -o tsv
# Disk snapshot of the data disk (before risky changes)
az snapshot create -g $RG -n spitedeck-data-$(date +%Y%m%d) --incremental true \
  --source $(az vm show -g $RG -n $VM --query "storageProfile.dataDisks[0].managedDisk.id" -o tsv)
```

If a deploy fails its health check, the VM goes back to the previous image and
records the bad one in `/var/lib/spitedeck/bad`; it will not retry that image.
Push a fix to main to deploy again.
