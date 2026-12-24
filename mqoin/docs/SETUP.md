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

3. To pay listeners on the test chain, make the payer wallet with FrostQore's own tool, since the node signs payouts with ML-DSA-65 today:

   ```sh
   qoinlocker new payer.wallet
   ```

4. Mine to the payer address until a coinbase is mature (60 blocks), then start the server with the payer settings in `server/listen_server.py`'s header: `MQOIN_PAYER_WALLET`, `MQOIN_PAYER_ADDRESS`, `MQOIN_PAYER_INPUT` (the mature coinbase id) and `MQOIN_PAYER_PASSWORD_FILE`.

Each payout is one transfer mined in one 5-minute round, so claims are paid in order, one per round.
