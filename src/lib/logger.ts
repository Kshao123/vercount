type LogLevel = "info" | "error" | "warn" | "debug";

function formatMessage(level: LogLevel, ...messages: unknown[]): string {
  const timestamp = new Date().toISOString();
  // Convert all messages to a string and join them
  const formattedMessages = messages
    .map((m) => (typeof m === "string" ? m : JSON.stringify(m, null, 2)))
    .join(" ");
  return `${timestamp} ${level}: ${formattedMessages}`;
}

const logger = {
  info(...messages: unknown[]): void {
    console.log(formatMessage("info", ...messages));
  },
  error(...messages: unknown[]): void {
    console.error(formatMessage("error", ...messages));
  },
  warn(...messages: unknown[]): void {
    console.warn(formatMessage("warn", ...messages));
  },
  debug(...messages: unknown[]): void {
    // Check if the environment is not production before logging debug messages
    if (process.env.NODE_ENV !== "production") {
      console.debug(formatMessage("debug", ...messages));
    }
  },
  // Add other logging levels if needed
};

type StepDetails = Record<string, string | number | boolean>;

export type LogStep = (name: string, details?: StepDetails) => void;

// Emit the full timeline in one line to limit log volume on hot routes.
export function createTrace(operation: string) {
  const startedAt = performance.now();
  const steps: { name: string; elapsedMs: number; details?: StepDetails }[] =
    [];

  const step: LogStep = (name, details) => {
    steps.push({
      name,
      elapsedMs: Math.round(performance.now() - startedAt),
      details,
    });
  };

  function finish(level: "info" | "warn" | "error", message = operation) {
    logger[level](
      message,
      JSON.stringify({
        operation,
        durationMs: Math.round(performance.now() - startedAt),
        steps,
      }),
    );
  }

  function response<T extends Response>(result: T): T {
    const { status } = result;
    step("Response prepared", { status });
    finish(status >= 500 ? "error" : status >= 400 ? "warn" : "info");
    return result;
  }

  return { step, finish, response };
}

export default logger;
