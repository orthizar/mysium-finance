# The browser smoke test's runner: Playwright's browsers and node, plus the bun the app runs on.
# Keep the tag equal to @playwright/test in package.json (bump both together, with the digest) and
# the bun version equal to the app's Dockerfiles.
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS bun
FROM mcr.microsoft.com/playwright:v1.66.0-noble@sha256:34fd38488e4367bb217f88795119f8f07eb2822ee8684d7f24d3430945319bbe
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV NEXT_TELEMETRY_DISABLED=1
