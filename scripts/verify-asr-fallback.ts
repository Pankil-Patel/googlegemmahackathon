/**
 * Verifies the ASR model availability fallback in src/lib/gemma.ts.
 *
 * OLLAMA_ASR_MODEL is read once at module load time, so to exercise both a
 * "preferred model IS installed" case and a "preferred model is NOT
 * installed" case in the same run, this script spawns itself twice as a
 * child process with different env vars (ASR_FALLBACK_CHECK_MODE=inner),
 * each time asking the child to resolve+report the ASR candidate list via
 * getModelConfig().
 *
 * Usage: npx tsx scripts/verify-asr-fallback.ts
 */
import { execSync } from "node:child_process";

const RESULT_MARKER = "ASR_FALLBACK_RESULT_JSON:";

interface InnerResult {
  requestedAsrModel: string;
  resolvedCandidates: string[];
  staticCandidates: string[];
  logs: string[];
}

async function runInner(): Promise<void> {
  const { getModelConfig } = await import("../src/lib/gemma");

  const logs: string[] = [];
  const originalInfo = console.info;
  const originalWarn = console.warn;
  console.info = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(" "));
  };
  console.warn = (...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(" "));
  };

  let config: Awaited<ReturnType<typeof getModelConfig>>;
  try {
    config = await getModelConfig();
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
  }

  const result: InnerResult = {
    requestedAsrModel: process.env.OLLAMA_ASR_MODEL ?? "",
    resolvedCandidates: config.local.asrCandidatesResolved,
    staticCandidates: config.local.asrCandidates,
    logs,
  };
  process.stdout.write(`\n${RESULT_MARKER}${JSON.stringify(result)}\n`);
}

function runChildCase(asrModelEnv: string): InnerResult {
  const raw = execSync("npx tsx scripts/verify-asr-fallback.ts", {
    env: {
      ...process.env,
      ASR_FALLBACK_CHECK_MODE: "inner",
      OLLAMA_ASR_MODEL: asrModelEnv,
    },
    encoding: "utf-8",
    cwd: process.cwd(),
  });
  const line = raw
    .split("\n")
    .find((l) => l.includes(RESULT_MARKER));
  if (!line) {
    throw new Error(`No result marker found in child output:\n${raw}`);
  }
  return JSON.parse(line.slice(line.indexOf(RESULT_MARKER) + RESULT_MARKER.length));
}

async function runOuter(): Promise<void> {
  let passed = 0;
  let failed = 0;
  const assert = (name: string, condition: boolean, extra = "") => {
    if (condition) {
      passed += 1;
      console.log(`  PASS  ${name}`);
    } else {
      failed += 1;
      console.log(`  FAIL  ${name}${extra ? `: ${extra}` : ""}`);
    }
  };

  console.log("== ASR model availability fallback ==");

  console.log("\n-- Case 1: preferred model is installed (gemma4:12b) --");
  const validCase = runChildCase("gemma4:12b");
  console.log("resolved:", validCase.resolvedCandidates);
  console.log("logs:", validCase.logs);
  assert(
    "resolved candidates non-empty",
    validCase.resolvedCandidates.length > 0,
  );
  const ollamaUnreachable = validCase.logs.some((l) =>
    l.includes("could not reach Ollama"),
  );
  if (!ollamaUnreachable) {
    assert(
      "preferred model chosen first when installed",
      validCase.resolvedCandidates[0] === "gemma4:12b",
      `got ${validCase.resolvedCandidates[0]}`,
    );
    assert(
      "no spurious fallback logged when preferred model IS installed",
      !validCase.logs.some((l) => l.includes("falling back to")),
    );
  } else {
    console.log(
      "  (Ollama unreachable in this environment — skipping installed-model assertions, fail-open path covers this.)",
    );
  }

  console.log(
    "\n-- Case 2: preferred model is NOT installed (bogus name) --",
  );
  const bogusModel = "gemma4:does-not-exist-999b";
  const fallbackCase = runChildCase(bogusModel);
  console.log("resolved:", fallbackCase.resolvedCandidates);
  console.log("logs:", fallbackCase.logs);

  assert(
    "resolved candidates non-empty even though preferred model missing",
    fallbackCase.resolvedCandidates.length > 0,
  );
  assert(
    "bogus model is not the chosen candidate",
    !fallbackCase.resolvedCandidates.includes(bogusModel) ||
      fallbackCase.resolvedCandidates[0] !== bogusModel,
  );
  const fallbackUnreachable = fallbackCase.logs.some((l) =>
    l.includes("could not reach Ollama"),
  );
  if (!fallbackUnreachable) {
    assert(
      "resolved candidate is an installed gemma* model",
      fallbackCase.resolvedCandidates.every((m) => /^gemma/i.test(m)),
      `resolved=${JSON.stringify(fallbackCase.resolvedCandidates)}`,
    );
    assert(
      "fallback decision was logged with [gemma-asr] style message",
      fallbackCase.logs.some(
        (l) => l.includes("not available locally, falling back to"),
      ),
      `logs=${JSON.stringify(fallbackCase.logs)}`,
    );
  } else {
    assert(
      "fails open to static candidate list when Ollama tags unreachable",
      fallbackCase.resolvedCandidates.length === fallbackCase.staticCandidates.length,
    );
    console.log(
      "  (Ollama unreachable in this environment — verified fail-open to hardcoded candidate list instead.)",
    );
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

async function main() {
  if (process.env.ASR_FALLBACK_CHECK_MODE === "inner") {
    await runInner();
    return;
  }
  await runOuter();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
