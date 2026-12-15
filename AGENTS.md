# 同時通訳

- Read README.md for architecture, contracts, data boundaries and validation scope.
- Preserve main/preload/renderer/shared ownership. Use existing audio/provider code.
- Run npm run typecheck, npm test, npm run build; run npm run test:browser for UI/audio changes.
- Never commit credentials, .env files, meeting recordings or real participant transcripts.
- Keep synthetic tests separate from real provider and physical device evidence.
- The room host owns provider costs. Check authorization and cancellation at the server boundary.
- Record behavior and validation changes in README.md and verification/. Do not claim a mock test proves real API quality.
- Put temporary Git worktrees under .worktrees/ in this repository and remove them after integration.
