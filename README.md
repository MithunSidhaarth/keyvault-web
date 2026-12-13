# keyvault web, hosted

Runs the real `keyvault web` server, the Axum binary from
[integral-830/keyvault](https://github.com/integral-830/keyvault), on a public
URL. The image clones that repository at commit `c742f36` and builds it with
`cargo build --release --locked`.

Nothing in the Rust source is modified. The server binds `127.0.0.1` on a random
port, and its `local_only` middleware rejects any request whose `Host` is not that
loopback address, and any POST whose `Origin` is not the loopback origin. That is
right for a local tool and fatal on a public host: every request would get 403.

`proxy.mjs` is the only addition. It listens on the platform port, starts the
server, waits for the port it prints, and forwards each request with `Host` and
`Origin` rewritten to the loopback values. Only the deployment's own origin is
rewritten, so the server's cross-origin check still rejects everything else. It
also caps request bodies (`MAX_BODY_MB`, default 25) so a stranger cannot fill
the host's disk.

## Run

    PORT=8080 MAX_BODY_MB=25 node proxy.mjs

Optional: set `GATE_TOKEN` to put the whole site behind HTTP basic auth (user
`keyvault`, password = the token). Unset, the site is open.

## What this deployment does not do

Files are written to the host's temporary disk while a request is processed and
deleted when it finishes. Upstream that disk is the user's own machine; here it
is a third party's. The page still calls itself a local session, because those
strings are compiled into the binary.
