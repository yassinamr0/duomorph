# The DuoMorph relay

Two computers at home cannot reach each other directly. The relay is the place where they meet: both connect to it, and it passes what one sends to the other.

It sees that two addresses are connected, when, and how much they send. It cannot read any of it, because the two computers encrypt everything with keys the relay never gets. It stores nothing and writes no logs.

## Run it on Cloudflare

This fits in Cloudflare's free plan for a small number of rooms: an idle room costs next to nothing, and 20 messages count as one of the 100,000 requests a day.

```
cd relay
npx wrangler login
npx wrangler deploy
```

It prints an address such as `duomorph-relay.your-name.workers.dev`. Open it in a browser: it must say `DuoMorph relay`.

## Or run it on your own server

It needs Node.js 22.14 or newer and no packages:

```
node relay/server.mjs 8787
```

Put a web server with HTTPS in front of it. Without HTTPS, DuoMorph accepts only addresses on your own computer or home network.

## Use it

For the rooms you create yourself:

```
/room relay duomorph-relay.your-name.workers.dev
```

Your friend needs no setting, because the code names the relay. To make it the relay of everybody who installs the plugin, set `RELAY` in `packages/daemon/src/config.ts`, run `npm run build` and release that.

## Test it

```
node --test relay/test/relay.test.mjs
RELAY=127.0.0.1:8787 node --test relay/test/relay.test.mjs   # against one that is running
```
