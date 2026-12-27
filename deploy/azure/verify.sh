#!/usr/bin/env bash
# SpiteDeck Azure verification. Creates no billable resources (a test room is
# made on the Azure server only; Railway is never touched).
# Run in Azure Cloud Shell after provision.sh:
#   bash deploy/azure/verify.sh status    # cloud-init, mount, containers, timers, health
#   bash deploy/azure/verify.sh smoke     # multiplayer over WebSockets on the public HTTPS URL
#   bash deploy/azure/verify.sh restart   # seat/hand/chat survive a container restart AND a VM reboot
#   bash deploy/azure/verify.sh backup    # nightly backup runs and lands OFF the VM in Blob Storage
#   bash deploy/azure/verify.sh guard     # with the data disk detached the game must NOT start
#                                         #   (takes the Azure site down ~5 min; run BEFORE migrating data)
#   bash deploy/azure/verify.sh all       # status, smoke, restart, backup, guard
set -uo pipefail
. ~/spitedeck.env
HERE=$(cd "$(dirname "$0")" && pwd)
URL=https://$HOST
FAILS=0
pass() { printf '  \033[32mPASS\033[0m  %s\n' "$*"; }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$*"; FAILS=$((FAILS+1)); }
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
run()  { az vm run-command invoke -g "$RG" -n "$VM" --command-id RunShellScript --scripts "$1" --query "value[0].message" -o tsv; }
healthy() { for i in $(seq 1 "${1:-60}"); do curl -sf -m 5 "$URL/healthz" >/dev/null 2>&1 && return 0; sleep 5; done; return 1; }
smoke() {
  local dir=~/.spitedeck-smoke
  [ -d "$dir/node_modules/socket.io-client" ] || npm install --silent --prefix "$dir" socket.io-client@4 >/dev/null
  cp "$HERE/../smoke/image-smoke.mjs" "$dir/image-smoke.mjs"
  node "$dir/image-smoke.mjs" "$URL" "$1" "$dir/state.json"
}

status() {
  step "Status"
  run "cloud-init status; findmnt -no SOURCE,TARGET,FSTYPE /mnt/spitedeck; ls -A /mnt/spitedeck/data; \
       systemctl is-active mnt-spitedeck.mount docker spitedeck; docker ps --format '{{.Names}} {{.Image}} {{.Status}}'; \
       systemctl list-timers 'spitedeck*' --no-pager | head -4; tail -3 /var/log/cloud-init-output.log"
  healthy 3 && pass "$URL/healthz" || bad "$URL/healthz not responding"
  CERT=$(echo | openssl s_client -connect "$HOST:443" -servername "$HOST" 2>/dev/null | openssl x509 -noout -issuer -enddate 2>/dev/null)
  [[ "$CERT" == *"Let's Encrypt"* ]] && pass "TLS certificate: $(echo "$CERT" | tr '\n' ' ')" || bad "unexpected TLS certificate: $CERT"
  CODE=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "http://$HOST/")
  [[ "$CODE" == 308* || "$CODE" == 301* ]] && pass "http:// redirects to https ($CODE)" || bad "http:// answered $CODE"
  for port in 22 3389 8080; do
    timeout 5 bash -c "</dev/tcp/$HOST/$port" 2>/dev/null && bad "port $port is reachable from the internet" || pass "port $port closed to the internet"
  done
}

smoke_test() { step "Multiplayer smoke test on $URL"; smoke play && pass "smoke test" || bad "smoke test"; }

restart_test() {
  step "Container restart keeps seat, hand and chat"
  smoke play >/dev/null || { bad "setup game"; return; }
  run "docker restart -t 10 spitedeck-app-1" >/dev/null
  healthy 30 || { bad "not healthy after container restart"; return; }
  smoke resume && pass "after container restart" || bad "after container restart"

  step "VM reboot keeps seat, hand and chat (and the game starts again by itself)"
  smoke play >/dev/null || { bad "setup game"; return; }
  az vm restart -g "$RG" -n "$VM" -o none
  healthy 60 || { bad "not healthy within 5 min of reboot"; return; }
  smoke resume && pass "after VM reboot" || bad "after VM reboot"
}

backup_test() {
  step "Backup runs and lands off the VM"
  run "systemctl start spitedeck-backup.service; journalctl -u spitedeck-backup -n 4 --no-pager -o cat; ls -l /mnt/spitedeck/backups | tail -2"
  ME=$(az ad signed-in-user show --query id -o tsv)
  SCOPE=$(az storage account show -g "$RG" -n "$SA" --query id -o tsv)/blobServices/default/containers/backups
  az role assignment create --assignee-object-id "$ME" --assignee-principal-type User \
    --role "Storage Blob Data Reader" --scope "$SCOPE" -o none 2>/dev/null || true
  for i in 1 2 3 4 5 6; do
    LIST=$(az storage blob list --account-name "$SA" -c backups --auth-mode login \
      --query "[].{name:name, bytes:properties.contentLength, at:properties.lastModified}" -o tsv 2>/dev/null) && [ -n "$LIST" ] && break
    sleep 30   # a new role assignment can take a few minutes to apply
  done
  [ -n "${LIST:-}" ] && { pass "backups in $SA/backups:"; echo "$LIST" | tail -3 | sed 's/^/        /'; } || bad "no backup blobs visible in $SA/backups"
}

guard_test() {
  step "Game must not start without its data disk (site will be down ~5 min)"
  read -r -p "  Type GUARD to detach the data disk and reboot the Azure VM: " A
  [ "$A" = GUARD ] || { echo "  skipped"; return; }
  DISK=$(az vm show -g "$RG" -n "$VM" --query "storageProfile.dataDisks[0].name" -o tsv)
  az vm disk detach -g "$RG" --vm-name "$VM" -n "$DISK" -o none
  az vm restart -g "$RG" -n "$VM" -o none
  sleep 60
  OUT=$(run "systemctl is-active mnt-spitedeck.mount docker spitedeck; ls -A /mnt/spitedeck | wc -l")
  echo "$OUT" | sed 's/^/    /'
  ! echo "$OUT" | grep -qx active && pass "mount, Docker and SpiteDeck all inactive without the disk" || bad "something is active without the disk"
  curl -s -m 8 -o /dev/null "$URL/healthz" && bad "the site answered without its data disk" || pass "nothing served without the data disk"
  az vm disk attach -g "$RG" --vm-name "$VM" -n "$DISK" --lun 0 --caching ReadWrite -o none
  az vm restart -g "$RG" -n "$VM" -o none
  healthy 60 && pass "back up with the data disk re-attached" || bad "not healthy after re-attaching the disk"
  run "ls -A /mnt/spitedeck/data" | sed 's/^/    /'
}

case "${1:-status}" in
  status) status ;;
  smoke) smoke_test ;;
  restart) restart_test ;;
  backup) backup_test ;;
  guard) guard_test ;;
  all) status; smoke_test; restart_test; backup_test; guard_test ;;
  *) echo "usage: verify.sh status|smoke|restart|backup|guard|all"; exit 2 ;;
esac
echo; [ "$FAILS" = 0 ] && echo "ALL CHECKS PASSED" || { echo "$FAILS CHECK(S) FAILED"; exit 1; }
