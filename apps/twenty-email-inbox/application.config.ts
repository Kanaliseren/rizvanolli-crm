/**
 * App-root entry point for the Email Inbox application config (plan §5).
 *
 * The actual `defineApplication({ ... })` call lives in
 * `src/application.config.ts`. twenty-sdk@2.37.0 resolves the application
 * config by probing, in order:
 *
 *   src/application.config.ts
 *   src/application-config.ts
 *   src/applicationConfig.ts
 *
 * and nothing else — an app-root file is never discovered, so entity
 * generation and the manifest build (`twenty app build` since 2.52) would fail with "Could not find the
 * application config file" if the definition lived here. This file therefore
 * re-exports the real definition so the app root still names its config where
 * the plan says it does.
 */
export { default } from './src/application.config';
