// The list of checks, in order. Each check lives in its own file.
import secretInCode from "./01-secret-in-code.mjs";
import envInGit from "./02-env-in-git.mjs";
import secretInBrowser from "./03-secret-in-browser.mjs";
import openDatabase from "./04-open-database.mjs";
import noSignInCheck from "./05-no-sign-in-check.mjs";
import priceFromBrowser from "./06-price-from-browser.mjs";
import webhookSignature from "./07-webhook-signature.mjs";
import aiNoLimit from "./08-ai-no-limit.mjs";
import builtFromInput from "./09-built-from-input.mjs";
import htmlAsIs from "./10-html-as-is.mjs";
import secretsInLogs from "./11-secrets-in-logs.mjs";
import safetySwitchOff from "./12-safety-switch-off.mjs";
import noLockfile from "./13-no-lockfile.mjs";

export const RULES = [
  secretInCode,
  envInGit,
  secretInBrowser,
  openDatabase,
  noSignInCheck,
  priceFromBrowser,
  webhookSignature,
  aiNoLimit,
  builtFromInput,
  htmlAsIs,
  secretsInLogs,
  safetySwitchOff,
  noLockfile,
];
