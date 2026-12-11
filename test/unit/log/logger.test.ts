import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  consoleSink,
  createLogger,
  fileSink,
  memorySink,
  stringLeaves,
  type LogEvent,
  type LogLevel,
  MAX_TEXT_LENGTH,
  REDACTED,
} from "../../../src/log/index.ts";

const profile = {
  person: {
    firstName: "Zebulon",
    lastName: "Quillfeather",
    preferredName: "Zeb",
  },
  contact: {
    email: "zebulon.q@example.com",
    phone: "(212) 555-0142",
    phoneType: "mobile",
  },
  address: {
    line1: "Imaginary Quarter Unit",
    city: "Faketown",
    postalCode: "00000",
    country: "Utopia",
  },
  links: { linkedin: "https://linkedin.example/in/zebq", github: "zebq-dev" },
  experience: [{ company: "Acme Widgets Ltd", title: "Sprocket Engineer" }],
  education: [{ school: "Hypothetical University", degree: "BSc Nonsense" }],
  answers: { why: "Because the Moonbase needs me", visa: "Unobtainium" },
};
const leaves = stringLeaves(profile);
const levels: LogLevel[] = ["debug", "info", "warn", "error"];
const fixed = () => new Date("2026-01-02T03:04:05.000Z");

const tmpDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tmpDirs.splice(0))
    rmSync(d, { recursive: true, force: true });
});

describe("redaction", () => {
  it("no profile string leaf survives any method in any text slot", () => {
    const sink = memorySink();
    const logger = createLogger({
      sink,
      sensitiveValues: leaves,
      level: "debug",
    });
    for (const leaf of leaves) {
      for (const level of levels) {
        logger[level]({
          step: leaf,
          fieldKey: leaf,
          msg: `got ${leaf} here`,
          status: "filled",
        });
        logger[level]({
          step: "review",
          url: `https://x.example/${encodeURIComponent(leaf)}?v=${encodeURIComponent(leaf)}`,
        });
      }
    }
    expect(sink.lines.length).toBe(leaves.length * levels.length * 2);
    const output = sink.lines.join("").toLowerCase();
    for (const leaf of leaves) {
      expect(output).not.toContain(leaf.toLowerCase());
      expect(output).not.toContain(encodeURIComponent(leaf).toLowerCase());
    }
  });

  it("replaces arbitrary email, phone and SSN-like strings in messages", () => {
    const sink = memorySink();
    const ssn = ["987", "65", "4321"].join("-");
    createLogger({ sink }).info({
      step: "s",
      msg: `a@b.example 212-555-0100 ${ssn}`,
    });
    const rec = JSON.parse(sink.lines[0] ?? "") as { msg: string };
    expect(rec.msg).toBe("[REDACTED] [REDACTED] [REDACTED]");
  });
});

describe("redaction in context", () => {
  it("sanitizes and decodes URLs embedded in messages", () => {
    const sink = memorySink();
    createLogger({ sink, sensitiveValues: leaves }).error({
      step: "open",
      msg: "page.goto failed at https://x.example/Zebulon%20Quillfeather?email=zebulon.q%40example.com",
    });
    const rec = JSON.parse(sink.lines[0] ?? "") as { msg: string };
    expect(rec.msg).toBe(
      "page.goto failed at https://x.example/[REDACTED] [REDACTED]",
    );
  });

  it("keeps numeric job IDs in URLs", () => {
    const sink = memorySink();
    createLogger({ sink }).info({
      step: "open",
      url: "https://x.example/jobs/4012345678",
    });
    expect(JSON.parse(sink.lines[0] ?? "")).toMatchObject({
      url: "https://x.example/jobs/4012345678",
    });
  });

  it("addSensitive scrubs values learned after creation", () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    logger.addSensitive(["Moonbase-7731"]);
    logger.info({ step: "verify", msg: "code Moonbase-7731" });
    expect(sink.lines.join("")).not.toContain("Moonbase-7731");
  });

  it("strips queries of percent-encoded nested URLs", () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    logger.info({
      step: "login",
      url: "https://x.example/login/https%3A%2F%2Fy.example%2Fcb%3Fcode%3D847291%26token%3Dabc",
    });
    logger.info({ step: "login", url: "https://x.example/a%3Fcode%3D847291" });
    logger.info({
      step: "login",
      msg: "redirect https%3A%2F%2Fy.example%2Fcb%3Fcode%3D847291",
    });
    const out = sink.lines.join("");
    expect(out).not.toContain("847291");
    expect(out).not.toContain("token");
    expect(JSON.parse(sink.lines[0] ?? "")).toMatchObject({
      url: "https://x.example/login/https://y.example/cb",
    });
  });

  it("drops credential-bearing fields before URL query and fragment cleanup", () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    for (const delimiter of ["?", "#"]) {
      const secret = `${delimiter}FixturePass7!Abcdef`;
      logger.addSecret(secret);
      const url = `https://x.example/login${secret}&session=fixture-token`;
      logger.info({ step: "login", url, msg: `Redirected to ${url}` });
    }
    for (const line of sink.lines) {
      expect(JSON.parse(line)).toMatchObject({ url: "[REDACTED]", msg: "[REDACTED]" });
    }
  });

  it("drops fields containing canonically equivalent or overlapping credentials", () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    logger.addSecret("Fixturé9!Example");
    const decomposed = "Fixture\u03019!Example";
    logger.info({ step: "login", msg: decomposed, url: `https://x.example/${encodeURIComponent(decomposed)}` });
    logger.addSecret("StartPass8!CommonTail");
    logger.addSecret("CommonTailSecret9!Suffix");
    logger.info({ step: "login", msg: "StartPass8!CommonTailSecret9!Suffix" });
    const [unicode, overlapping] = sink.lines.map((line) => JSON.parse(line));
    expect(unicode).toMatchObject({ url: "[REDACTED]", msg: "[REDACTED]" });
    expect(overlapping).toMatchObject({ msg: "[REDACTED]" });
  });

  it("checks for credentials again after URL canonicalization", () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    logger.addSecret("https://example.test/FixturePass9!Example");
    const url = "https://example.test/extra/%252e%252e/FixturePass9!Example";
    logger.info({ step: "open", url, msg: url });
    expect(JSON.parse(sink.lines[0]!)).toMatchObject({ url: REDACTED, msg: REDACTED });
  });

  it("redacts encoded credentials adjacent to invalid bytes and credentials formed by JSON escaping", () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    logger.addSecret("FixturePassword9#");
    logger.addSecret("Fixture\\nPassword9!");
    logger.info({ step: "open", msg: "FixturePassword9%23%FF" });
    logger.info({ step: "open", msg: "Fixture\nPassword9!" });
    expect(sink.lines.map((line) => JSON.parse(line).msg)).toEqual([REDACTED, REDACTED]);
    expect(sink.lines.join("")).not.toContain("Fixture");
  });

  it("cleans URLs and encodings in step and fieldKey too", () => {
    const sink = memorySink();
    createLogger({ sink }).info({
      step: "open https://x.example/a?token=SECRET1",
      fieldKey: "jane%40example.com",
    });
    const out = sink.lines.join("");
    expect(out).not.toContain("SECRET1");
    expect(out).not.toContain("example.com");
  });

  it("survives a closed stderr when reporting a sink failure", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => {
      throw new Error("EPIPE");
    });
    const logger = createLogger({
      sink: {
        write: () => {
          throw new Error("disk full");
        },
      },
    });
    expect(() => logger.info({ step: "a" })).not.toThrow();
  });

  it("redacts a status passed through a cast", () => {
    const sink = memorySink();
    createLogger({ sink, sensitiveValues: leaves }).info({
      step: "s",
      status: "Zebulon" as LogEvent["status"],
    });
    expect(sink.lines.join("")).not.toContain("Zebulon");
  });

  it("truncates long text after redaction", () => {
    const sink = memorySink();
    createLogger({ sink }).info({
      step: "s",
      msg: "x".repeat(MAX_TEXT_LENGTH + 10),
    });
    const rec = JSON.parse(sink.lines[0] ?? "") as { msg: string };
    expect(rec.msg).toBe("x".repeat(MAX_TEXT_LENGTH) + "…[truncated]");
  });
});

describe("logging", () => {
  it("logs URLs without query string or fragment", () => {
    const sink = memorySink();
    createLogger({ sink }).info({
      step: "open",
      url: "https://x.example/a?email=a@example.com#f",
    });
    expect(JSON.parse(sink.lines[0] ?? "")).toMatchObject({
      url: "https://x.example/a",
    });
    expect(sink.lines.join("")).not.toContain("a@example.com");
  });

  it("writes one JSON line with the documented fields", () => {
    const sink = memorySink();
    createLogger({ sink, now: fixed }).warn({
      step: "personal",
      fieldKey: "first-name",
      status: "filled",
      durationMs: 12,
      url: "https://x.example/apply",
      msg: "ok",
    });
    expect(sink.lines).toEqual([
      '{"ts":"2026-01-02T03:04:05.000Z","level":"warn","step":"personal","fieldKey":"first-name",' +
        '"status":"filled","durationMs":12,"url":"https://x.example/apply","msg":"ok"}\n',
    ]);
  });

  it("omits unset fields and non-finite durations", () => {
    const sink = memorySink();
    createLogger({ sink, now: fixed }).info({
      step: "s",
      durationMs: Number.NaN,
    });
    expect(sink.lines).toEqual([
      '{"ts":"2026-01-02T03:04:05.000Z","level":"info","step":"s"}\n',
    ]);
  });

  it("filters levels below the threshold (default info)", () => {
    const sink = memorySink();
    const logger = createLogger({ sink });
    logger.debug({ step: "d" });
    logger.info({ step: "i" });
    logger.error({ step: "e" });
    expect(sink.lines).toHaveLength(2);
  });

  it("rejects an unknown level", () => {
    expect(() =>
      createLogger({ sink: memorySink(), level: "verbose" as LogLevel }),
    ).toThrow("Unknown log level: verbose");
  });

  it("logs wrong-typed fields instead of throwing", () => {
    const sink = memorySink();
    const event = {
      step: undefined,
      fieldKey: 7,
      url: 5,
      msg: null,
    } as unknown as LogEvent;
    createLogger({ sink, now: fixed }).info(event);
    expect(JSON.parse(sink.lines[0] ?? "")).toMatchObject({
      step: "undefined",
      fieldKey: "7",
      url: "[invalid-url]",
      msg: "null",
    });
  });

  it("cannot log a field value, even through a cast", () => {
    const sink = memorySink();
    const event = { step: "s", value: "Zebulon-secret" } as unknown as LogEvent;
    createLogger({ sink }).info(event);
    expect(sink.lines.join("")).not.toContain("Zebulon-secret");
  });
});

describe("sinks", () => {
  it("fileSink appends lines to a 0600 file", () => {
    const dir = mkdtemp();
    const path = join(dir, "steps.log");
    const logger = createLogger({ sink: fileSink(path), now: fixed });
    logger.info({ step: "a" });
    logger.info({ step: "b" });
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("reports a failing sink once and never throws", () => {
    const spy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const logger = createLogger({
      sink: fileSink(join(mkdtemp(), "missing", "steps.log")),
    });
    logger.info({ step: "a" });
    logger.info({ step: "b" });
    const bad = createLogger({
      sink: {
        write: () => {
          throw "boom";
        },
      },
    });
    bad.info({ step: "c" });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1]?.[0]).toBe("step log write failed: boom\n");
    const leaky = createLogger({
      sink: {
        write: () => {
          throw new Error("cannot write a@b.example");
        },
      },
    });
    leaky.info({ step: "d" });
    expect(spy.mock.calls[2]?.[0]).toBe(
      `step log write failed: cannot write ${REDACTED}\n`,
    );
    const credential = "Fixture#Pass9!Example";
    const secretSink = createLogger({
      sink: { write() { throw new Error(`sink: ${encodeURIComponent(credential)}`); } },
    });
    secretSink.addSecret(credential);
    secretSink.info({ step: "e" });
    expect(spy.mock.calls[3]?.[0]).toBe(`step log write failed: ${REDACTED}\n`);
  });

  it("consoleSink writes to the given stream", () => {
    const write = vi.fn();
    consoleSink({ write }).write("x\n");
    expect(write).toHaveBeenCalledWith("x\n");
  });

  it("consoleSink defaults to stderr", () => {
    const spy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    consoleSink().write("y\n");
    expect(spy).toHaveBeenCalledWith("y\n");
  });
});

function mkdtemp(): string {
  const d = mkdtempSync(join(tmpdir(), "steplog-"));
  tmpDirs.push(d);
  return d;
}
