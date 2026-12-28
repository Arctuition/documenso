#!/usr/bin/env bash

# Exit on error.
set -e

SCRIPT_DIR="$(readlink -f "$(dirname "$0")")"
WEB_APP_DIR="$SCRIPT_DIR/.."

# Store the original directory
ORIGINAL_DIR=$(pwd)

# Set up trap to ensure we return to original directory
trap 'cd "$ORIGINAL_DIR"' EXIT

cd "$WEB_APP_DIR"

start_time=$(date +%s)

echo "[Build]: Extracting and compiling translations"
npm run translate --prefix ../../

echo "[Build]: Building app"
npm run build:app

if [ -n "$NEXT_PUBLIC_ASSET_URL" ]; then
  echo "[Build]: Building the same-origin signing fallback"
  env -u NEXT_PUBLIC_ASSET_URL SIGNING_ORIGIN_BUILD=1 NODE_ENV=production react-router build
fi

echo "[Build]: Building server"
npm run build:server

# Copy over the entry point for the server.
cp server/main.js build/server/main.js

# Copy over all web.js translations
cp -r ../../packages/lib/translations build/server/hono/packages/lib/translations

# Upload hashed client assets to CDN bucket when configured.
# Skip --delete so stale HTML still referencing old chunks keeps working.
if [ -n "$CDN_S3_BUCKET" ]; then
  echo "[Build]: Uploading assets to s3://$CDN_S3_BUCKET/assets/"
  aws s3 sync build/client/assets/ "s3://$CDN_S3_BUCKET/assets/" \
    --cache-control "public, immutable, max-age=31536000" \
    --no-progress

  # app.css loads /fonts/ from the CDN too. Their names carry no hash, so cache them for a day.
  echo "[Build]: Uploading fonts to s3://$CDN_S3_BUCKET/fonts/"
  aws s3 sync build/client/fonts/ "s3://$CDN_S3_BUCKET/fonts/" \
    --content-type "font/ttf" \
    --cache-control "public, max-age=86400" \
    --no-progress
fi

# Time taken
end_time=$(date +%s)

echo "[Build]: Done in $((end_time - start_time)) seconds"