# UI Test Agent runtime. Browser binaries come from the official Playwright image,
# pinned to the same version as @playwright/test in package.json (keep them in sync).
# The test console also needs the Playwright MCP server and its browser build, copied
# from the official MCP image (keep the tag in sync with docker/mcp.Dockerfile).
FROM mcr.microsoft.com/playwright/mcp:v0.0.88 AS pwmcp
FROM mcr.microsoft.com/playwright:v1.66.1-noble
COPY --from=pwmcp /app /opt/pwmcp
COPY --from=pwmcp /ms-playwright/ /ms-playwright/

# Corporate proxy that inspects HTTPS? Put its root certificate(s) as *.crt in
# docker/certs/ and they are trusted by apt, npm and Node. Empty folder = no-op.
COPY docker/certs/ /usr/local/share/ca-certificates/extra/
RUN update-ca-certificates >/dev/null 2>&1 || true
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

# Extras for manual-sso logins only: a virtual screen you can see in your own
# browser through noVNC (http://localhost:6080/vnc.html).
RUN apt-get update \
 && apt-get install -y --no-install-recommends x11vnc novnc websockify fluxbox \
 && rm -rf /var/lib/apt/lists/*

# Claude Code (headless) for the test console. Auth comes from CLAUDE_CODE_OAUTH_TOKEN
# or ANTHROPIC_API_KEY in .env; nothing is baked into the image.
RUN npm install -g @anthropic-ai/claude-code@latest --no-audit --no-fund \
 && claude --version

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && chown -R pwuser:pwuser /app
COPY --chown=pwuser:pwuser . .
COPY --chmod=755 docker/login-entrypoint.sh /usr/local/bin/login-entrypoint.sh
COPY --chmod=755 docker/console-entrypoint.sh /usr/local/bin/console-entrypoint.sh

USER pwuser
ENV CI=1
CMD ["npm", "run", "env:list"]
