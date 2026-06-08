#!/usr/bin/env bash
# NEXUS — First-Time Setup Script
set -e

echo "🚀 NEXUS Trading Platform Setup"
echo "================================"

# Check prerequisites
command -v python3 >/dev/null 2>&1 || { echo "❌ Python 3.11+ required"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "❌ Node.js 20+ required"; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "Installing pnpm..."; npm install -g pnpm; }

PY_VERSION=$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')
echo "✓ Python $PY_VERSION"
echo "✓ Node $(node -v)"
echo "✓ pnpm $(pnpm -v)"

# Create .env if not exists
if [ ! -f .env ]; then
  echo ""
  echo "📝 Creating .env from template..."
  cp .env.example .env

  # Generate encryption key
  ENC_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  HMAC_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")

  # Replace placeholders (works on both macOS and Linux)
  if [[ "$OSTYPE" == "darwin"* ]]; then
    sed -i '' "s/NEXUS_ENCRYPTION_KEY=/NEXUS_ENCRYPTION_KEY=$ENC_KEY/" .env
    sed -i '' "s/NEXUS_HMAC_SECRET=/NEXUS_HMAC_SECRET=$HMAC_KEY/" .env
  else
    sed -i "s/NEXUS_ENCRYPTION_KEY=/NEXUS_ENCRYPTION_KEY=$ENC_KEY/" .env
    sed -i "s/NEXUS_HMAC_SECRET=/NEXUS_HMAC_SECRET=$HMAC_KEY/" .env
  fi

  echo "✓ .env created with auto-generated keys"
  echo "⚠  Add your API keys to .env before trading"
fi

# Install Python deps
echo ""
echo "📦 Installing Python dependencies..."
pip install -e ".[dev]" --quiet

# Install Node deps
echo "📦 Installing Node dependencies..."
pnpm install --silent

# Build TypeScript packages
echo "🔨 Building TypeScript packages..."
pnpm build --silent

# Run tests
echo ""
echo "🧪 Running tests..."
echo "Python:"
python3 -m pytest packages/regime_engine/tests/ -q 2>&1 | tail -5

echo ""
echo "✅ Setup complete!"
echo ""
echo "Next steps:"
echo "  1. Add your API keys to .env"
echo "  2. Start the API:  uvicorn apps.api.main:app --reload"
echo "  3. Start frontend: cd apps/frontend && pnpm dev"
echo "  4. Add MCP to Claude Desktop — see README.md"
echo ""
echo "For Docker: docker-compose up -d"
