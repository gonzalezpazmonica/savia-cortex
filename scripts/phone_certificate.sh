#!/bin/sh
# SC-012: makes the certificate of the phone page with the `openssl` program: an authority of its
# own, one server certificate for one name or address, and then DESTROYS the authority's key, so
# nobody can use that authority to make another certificate the phone would trust. Renewing (before
# 397 days) therefore means running this again and installing the new authority on the phone.
#
#   sh scripts/phone_certificate.sh <new phone directory> <VPN address or name>
set -eu
umask 077

[ "$#" -eq 2 ] || { echo "Usage: phone_certificate.sh <phone directory> <VPN address or name>" >&2; exit 2; }
dir=$1
host=$2
case $host in
  ''|-*|*[!A-Za-z0-9.:-]*) echo "Not a name or an address: $host" >&2; exit 2 ;;
  *:*) san="IP:$host" ;;
  *[!0-9.]*) san="DNS:$host" ;;
  *) san="IP:$host" ;;
esac
for file in authority.crt server.crt server.key; do
  [ ! -e "$dir/$file" ] || { echo "$dir/$file already exists: nothing was changed" >&2; exit 1; }
done

mkdir -p "$dir"
chmod 700 "$dir"
work=$(mktemp -d "$dir/.work.XXXXXX")
# The authority key never outlives this script, however it ends.
destroy() {
  if [ -f "$work/authority.key" ] && command -v shred >/dev/null 2>&1; then shred -u "$work/authority.key"; fi
  rm -rf "$work"
}
trap destroy EXIT
trap 'exit 1' INT TERM HUP

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 397 \
  -subj "/CN=Cortex memoria ($host)" -keyout "$work/authority.key" -out "$work/authority.crt" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign"
openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=Cortex memoria" \
  -keyout "$work/server.key" -out "$work/server.csr"
cat > "$work/server.ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=$san
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EOF
openssl x509 -req -in "$work/server.csr" -CA "$work/authority.crt" -CAkey "$work/authority.key" \
  -set_serial "0x$(openssl rand -hex 16)" -days 397 -extfile "$work/server.ext" -out "$work/server.crt"

mv "$work/authority.crt" "$work/server.crt" "$work/server.key" "$dir/"
echo "Done. Install $dir/authority.crt on the phone. The authority key has been destroyed."
