# Connecting mQoin to a FrostQore test node

One command at a time. Each step says what it does. Use a trusted Linux machine with a built FrostQore (`qoin-node`, `icelynx`, `frostweaver`, `qoinlocker` on your PATH). The node RPC must stay on 127.0.0.1.

1. Start the listener with real blocks (replace PORT with your node's RPC port):

   ```sh
   MQOIN_NODE_PORT=PORT python3 mqoin/server/listen_server.py
   ```

2. To let this machine mine from the app, stop step 1 and start it this way instead:

   ```sh
   MQOIN_NODE_PORT=PORT MQOIN_MINER=1 python3 mqoin/server/listen_server.py
   ```

   Mining can only be started from a browser on the same machine.

3. To pay listeners on the test chain, make a payer wallet from a key sound:

   ```sh
   cargo run --release --manifest-path mqoin/tools/sinewallet/Cargo.toml -- export payer-key.wav payer.wallet
   ```

   It asks for a password of 12 or more characters and prints the payer address. The file is the same format `qoinlocker new` writes.

4. Mine to the payer address until a coinbase is mature (60 blocks), then start the server with the payer settings in `server/listen_server.py`'s header: `MQOIN_PAYER_WALLET`, `MQOIN_PAYER_ADDRESS`, `MQOIN_PAYER_INPUT` (the mature coinbase id) and `MQOIN_PAYER_PASSWORD_FILE`.

Each payout is one transfer mined in one 5-minute round, so claims are paid in order, one per round.
