{
  description = "Local SQLite-backed Headscale + Taildrive integration test harness";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in {
      devShells = forAllSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in {
          default = pkgs.mkShell {
            packages = with pkgs; [
              headscale
              tailscale
              caddy
              sqlite
              go
              nodejs_24
              ffmpeg
            ];
            shellHook = ''
              echo "Taildrive Headscale harness shell ready (SQLite + embedded DERP)."
              echo "Run: nix run ./test-harness/headscale#headscale-harness"
            '';
          };
        });

      apps = forAllSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          runner = pkgs.writeShellApplication {
            name = "headscale-harness";
            runtimeInputs = with pkgs; [ headscale tailscale caddy sqlite nodejs_24 curl coreutils ];
            text = ''
              set -euo pipefail
              WORKDIR="$(pwd)/test-harness/headscale"
              STATE="''${WORKDIR}/.state/nix"
              FIXTURES="''${WORKDIR}/fixtures"
              mkdir -p "''${STATE}/headscale" "''${STATE}/exit-node" "''${STATE}/fileserver" "''${FIXTURES}/mediarw" "''${FIXTURES}/docsro"

              printf '# Read-only fixture\n' > "''${FIXTURES}/docsro/README.md"
              printf '# Writable fixture\n' > "''${FIXTURES}/mediarw/notes.md"

              sed \
                -e "s|/var/lib/headscale|''${STATE}/headscale|g" \
                -e "s|/etc/headscale/policy.hujson|''${WORKDIR}/policy.hujson|g" \
                "''${WORKDIR}/config.yaml" > "''${STATE}/config.yaml"

              cleanup() {
                kill "''${HS_PID:-}" "''${CADDY_PID:-}" "''${EXIT_PID:-}" "''${FS_PID:-}" 2>/dev/null || true
                rm -rf "''${STATE}" "''${WORKDIR}/.env.test"
              }
              trap cleanup EXIT INT TERM

              headscale serve -c "''${STATE}/config.yaml" &
              HS_PID=$!

              for _ in $(seq 1 40); do
                curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1 && break
                sleep 0.5
              done

              caddy run --config "''${WORKDIR}/Caddyfile" --adapter caddyfile &
              CADDY_PID=$!

              headscale -c "''${STATE}/config.yaml" users create test || true
              UID_NUM="$(headscale -c "''${STATE}/config.yaml" users list -o json | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.find(x=>x.name==='test')?.id||'');")"

              mint() {
                headscale -c "''${STATE}/config.yaml" preauthkeys create --user "''${UID_NUM}" --reusable --ephemeral --expiration 24h --tags "$1" | tail -n 1 | tr -d '[:space:]'
              }

              EXIT_KEY="$(mint tag:exit-node)"
              FS_KEY="$(mint tag:fileserver)"
              OUTER_KEY="$(mint tag:outer)"
              INNER_KEY="$(mint tag:inner)"

              tailscaled --tun=userspace-networking --state="''${STATE}/exit-node/tailscaled.state" --socket="''${STATE}/exit-node/ts.sock" &
              EXIT_PID=$!
              tailscaled --tun=userspace-networking --state="''${STATE}/fileserver/tailscaled.state" --socket="''${STATE}/fileserver/ts.sock" &
              FS_PID=$!
              sleep 2

              tailscale --socket="''${STATE}/exit-node/ts.sock" up --login-server=http://127.0.0.1:8080 --auth-key="''${EXIT_KEY}" --hostname=exit-home --advertise-exit-node --accept-dns=false
              tailscale --socket="''${STATE}/fileserver/ts.sock" up --login-server=http://127.0.0.1:8080 --auth-key="''${FS_KEY}" --hostname=nas-01 --accept-dns=false
              tailscale --socket="''${STATE}/fileserver/ts.sock" drive share mediarw "''${FIXTURES}/mediarw" || true
              tailscale --socket="''${STATE}/fileserver/ts.sock" drive share docsro "''${FIXTURES}/docsro" || true

              PUBKEY="$(curl -fsS 'http://127.0.0.1:8080/key?v=130' | node -e "const r=require('fs').readFileSync(0,'utf8'); try{console.log(JSON.parse(r).publicKey||'')}catch{console.log(r.trim())}")"

              cat > "''${WORKDIR}/.env.test" <<EOF
              HEADSCALE_CONTROL_URL=http://127.0.0.1:8088
              HEADSCALE_INTERNAL_URL=http://127.0.0.1:8080
              HEADSCALE_PUBLIC_KEY=''${PUBKEY}
              TS_EXIT_NODE=exit-home
              TS_OUTER_AUTHKEY=''${OUTER_KEY}
              TS_INNER_AUTHKEY=''${INNER_KEY}
              TS_FILESERVER=nas-01
              TS_TAILNET=taildrive.test
              TS_SHARE_RW=mediarw
              TS_SHARE_RO=docsro
              EOF

              echo "Nix Headscale harness active. Env written to ''${WORKDIR}/.env.test. Ctrl+C to stop."
              wait
            '';
          };
        in {
          headscale-harness = {
            type = "app";
            program = "${runner}/bin/headscale-harness";
          };
        });
    };
}
