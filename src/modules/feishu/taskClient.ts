import { asObject, stringValue } from "./dto";
import { FeishuError, FeishuTransport } from "./transport";

export type FeishuTaskState = "todo" | "done";

export interface FeishuTaskStatus {
  guid: string;
  status: FeishuTaskState;
  completedAt?: string;
  summary?: string;
  url?: string;
}

export interface TaskClient {
  getTask(guid: string): Promise<FeishuTaskStatus | undefined>;
  setTaskCompleted(guid: string, completed: boolean): Promise<FeishuTaskStatus>;
}

const NOT_FOUND_CODES = new Set([1470404, 1470400]);

export class FeishuTaskClient implements TaskClient {
  constructor(private readonly transport: FeishuTransport) {}

  async getTask(guid: string): Promise<FeishuTaskStatus | undefined> {
    try {
      const data = await this.transport.request(
        "GET",
        `/task/v2/tasks/${encodeURIComponent(guid)}`,
      );
      return parseTask(guid, data);
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  async setTaskCompleted(
    guid: string,
    completed: boolean,
  ): Promise<FeishuTaskStatus> {
    const completedAt = completed ? String(Date.now()) : "0";
    const data = await this.transport.request(
      "PATCH",
      `/task/v2/tasks/${encodeURIComponent(guid)}`,
      {
        task: { completed_at: completedAt },
        update_fields: ["completed_at"],
      },
    );
    return parseTask(guid, data);
  }
}

export function parseTask(
  fallbackGuid: string,
  data: Record<string, unknown>,
): FeishuTaskStatus {
  const task = asObject(data.task);
  const guid = stringValue(task.guid) || fallbackGuid;
  const completedAt = stringValue(task.completed_at);
  const rawStatus = stringValue(task.status);
  const done =
    rawStatus === "done" || Boolean(completedAt && completedAt !== "0");
  return {
    guid,
    status: done ? "done" : "todo",
    completedAt: done ? completedAt : undefined,
    summary: stringValue(task.summary),
    url: stringValue(task.url),
  };
}

function isNotFound(error: unknown): boolean {
  if (!(error instanceof FeishuError)) return false;
  return (
    error.status === 404 ||
    Boolean(error.code && NOT_FOUND_CODES.has(error.code))
  );
}
