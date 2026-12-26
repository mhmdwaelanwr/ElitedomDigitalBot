#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
src=$PWD
state="$HOME/.local/share/elitedom-digital"
mkdir -p "$state"
unset BOT_TOKEN ADMIN_ID LIVE_CHANNEL STOREBAT_API_KEY
node -e "require('node:sqlite')" || { echo 'Node.js 24 recommended. SQLite support required.'; exit 1; }
node --test store.test.js supplier.test.js
cd "$state"
if [[ ! -f .env ]]; then
  read -rsp "BotFather token (hidden): " token
  echo
  [[ $token =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || { echo 'Invalid token format'; exit 1; }
  printf 'BOT_TOKEN=%s\nADMIN_ID=0\nLIVE_CHANNEL=\n' "$token" > .env
  unset token
fi
if grep -qx 'ADMIN_ID=0' .env; then
  read -rp 'Your numeric Telegram ID (press Enter if unknown): ' admin
  if [[ -z $admin ]]; then
    echo 'Send /id to @ElitedomDigitalBot, press Ctrl+C here, then rerun this script.'
  else
    [[ $admin =~ ^[1-9][0-9]{0,15}$ ]] || exit 1
    sed -i "s/^ADMIN_ID=0$/ADMIN_ID=$admin/" .env
  fi
fi
exec node --env-file=.env "$src/bot.js"
