#!/bin/bash
# ───────────────────────────────────────────────────────────────
#  Century Mini Football — LAN Launcher
#  Double-click this file to start the game server on your Mac.
#  Everyone on the same WiFi can play by visiting the printed URL.
# ───────────────────────────────────────────────────────────────

# Change to the folder where this script lives
cd "$(dirname "$0")"

# Kill anything already using port 3000
lsof -ti :3001 | xargs kill -9 2>/dev/null

# Make sure dependencies are installed
if [ ! -d "node_modules" ]; then
  echo "📦 Installing dependencies (first run only)..."
  npm install
fi

# Print a nice header
echo ""
echo "  ██████╗███████╗███╗   ██╗████████╗██╗   ██╗██████╗ ██╗   ██╗"
echo "  ██╔════╝██╔════╝████╗  ██║╚══██╔══╝██║   ██║██╔══██╗╚██╗ ██╔╝"
echo "  ██║     █████╗  ██╔██╗ ██║   ██║   ██║   ██║██████╔╝ ╚████╔╝ "
echo "  ██║     ██╔══╝  ██║╚██╗██║   ██║   ██║   ██║██╔══██╗  ╚██╔╝  "
echo "  ╚██████╗███████╗██║ ╚████║   ██║   ╚██████╔╝██║  ██║   ██║   "
echo "   ╚═════╝╚══════╝╚═╝  ╚═══╝   ╚═╝    ╚═════╝ ╚═╝  ╚═╝   ╚═╝  "
echo ""
echo "  ⚽  Century Mini Football — LAN Server"
echo ""

# Start server in background so we can capture output and open browser
node server.js &
SERVER_PID=$!

# Wait briefly for server to print the LAN IP
sleep 1.5

# Grab the LAN IP from the network interfaces
LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "localhost")
PORT=3001

echo ""
echo "  ┌─────────────────────────────────────────────┐"
echo "  │  🖥️  Your browser:  http://localhost:$PORT     │"
echo "  │  📱  Teammates:     http://$LAN_IP:$PORT  │"
echo "  │                                             │"
echo "  │  Share the 📱 link with everyone on WiFi!  │"
echo "  └─────────────────────────────────────────────┘"
echo ""
echo "  Press Ctrl+C to stop the server."
echo ""

# Open game in default browser
open "http://localhost:$PORT"

# Wait for the server process (keeps terminal open)
wait $SERVER_PID
