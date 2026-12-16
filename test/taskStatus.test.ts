import { assert } from "chai";
import { config } from "../package.json";
import { validateMapping } from "../src/modules/annotations/mapping";
import { NativeAnnotationService } from "../src/modules/annotations/service";
import { emptyAnnotationState } from "../src/modules/annotations/store";
import { FEISHU_SCOPES, TASK_SCOPES } from "../src/modules/feishuDeviceAuth";
import {
  FeishuTaskClient,
  parseTask,
  type FeishuTaskStatus,
} from "../src/modules/feishu/taskClient";
import { OAuthService } from "../src/modules/oauthService";
import { renderTaskCell, TaskStatusService } from "../src/modules/taskStatus";

const SAMPLE_GUID = "fe23f699-3bed-409d-9d8c-260fc3fee36d";

function v4Mapping(overrides: Record<string, unknown> = {}) {
  return {
    schema: "zotero-feishu-mapping/v4",
    zotero: {
      library_id: 1,
      item_key: "ABCD1234",
      source_url: "https://arxiv.org/abs/2601.00001",
      source_attachments: [
        { key: "EFGH5678", content_type: "application/pdf" },
      ],
    },
    documents: {
      "outline-expanded": {
        title: "逐节精读",
        document_id: "DocOutline1",
        url: "https://my.feishu.cn/docx/DocOutline1",
        html_attachment_key: "HTML0001",
      },
      "full-translation": null,
      "english-original": null,
      "structured-synthesis": null,
    },
    default_annotation_target: null,
    task_guid: SAMPLE_GUID,
    ...overrides,
  };
}

describe("feishu task status", function () {
  it("validates zotero-feishu-mapping/v4 with a single task_guid or null", function () {
    const withTask = validateMapping(v4Mapping());
    assert.equal(withTask.schema, "zotero-feishu-mapping/v4");
    assert.equal(
      withTask.schema === "zotero-feishu-mapping/v4"
        ? withTask.task_guid
        : null,
      SAMPLE_GUID,
    );

    const withoutTask = validateMapping(v4Mapping({ task_guid: null }));
    assert.equal(
      withoutTask.schema === "zotero-feishu-mapping/v4"
        ? withoutTask.task_guid
        : "unexpected",
      null,
    );

    assert.throws(
      () => validateMapping(v4Mapping({ task_guid: "not-a-uuid" })),
      /invalid task_guid/,
    );
    assert.throws(
      () => validateMapping(v4Mapping({ task_guid: [SAMPLE_GUID] })),
      /invalid task_guid/,
    );
    const missingTaskField = v4Mapping();
    delete (missingTaskField as any).task_guid;
    assert.throws(() => validateMapping(missingTaskField), /wrong fields/);
  });

  it("includes Feishu task scopes in OAuth scopes and reports missing task scopes", function () {
    assert.isTrue(TASK_SCOPES.every((scope) => FEISHU_SCOPES.includes(scope)));
    const oauth = new OAuthService(undefined, {
      getTokens: () => ({ scope: "task:task:read" }),
    } as any);
    assert.deepEqual(oauth.missingTaskScopes(), ["task:task:write"]);
  });

  it("parses and updates tasks via FeishuTaskClient", async function () {
    assert.equal(
      parseTask(SAMPLE_GUID, {
        task: { guid: SAMPLE_GUID, status: "todo", completed_at: "0" },
      }).status,
      "todo",
    );
    assert.equal(
      parseTask(SAMPLE_GUID, {
        task: {
          guid: SAMPLE_GUID,
          status: "done",
          completed_at: "1797400000000",
        },
      }).status,
      "done",
    );

    const calls: Array<{
      method: string;
      path: string;
      body?: Record<string, unknown>;
    }> = [];
    const client = new FeishuTaskClient({
      request: async (
        method: string,
        path: string,
        body?: Record<string, unknown>,
      ) => {
        calls.push({ method, path, body });
        if (method === "GET") {
          return {
            task: { guid: SAMPLE_GUID, status: "todo", completed_at: "0" },
          };
        }
        const completedAt = String((body?.task as any)?.completed_at || "0");
        return {
          task: {
            guid: SAMPLE_GUID,
            status: completedAt === "0" ? "todo" : "done",
            completed_at: completedAt,
          },
        };
      },
    } as any);

    const fetched = await client.getTask(SAMPLE_GUID);
    assert.equal(fetched?.status, "todo");
    const completed = await client.setTaskCompleted(SAMPLE_GUID, true);
    assert.equal(completed.status, "done");
    const reopened = await client.setTaskCompleted(SAMPLE_GUID, false);
    assert.equal(reopened.status, "todo");

    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].path, `/task/v2/tasks/${SAMPLE_GUID}`);
    assert.equal(calls[1].method, "PATCH");
    assert.deepEqual(calls[1].body?.update_fields, ["completed_at"]);
    assert.notEqual((calls[1].body?.task as any)?.completed_at, "0");
    assert.equal((calls[2].body?.task as any)?.completed_at, "0");
  });

  it("renders interactive × / ✓ task cells and stops propagation on click", function () {
    const doc = Zotero.getMainWindow().document;
    let clicked = 0;
    const todoCell = renderTaskCell(
      "todo",
      "feishu-task",
      doc,
      "Incomplete",
      () => clicked++,
    );
    const todoControl = todoCell.querySelector(".is-todo") as HTMLElement;
    assert.exists(todoControl);
    assert.equal(todoControl.textContent, "×");
    assert.equal(todoControl.getAttribute("role"), "button");

    const doneCell = renderTaskCell("done", "feishu-task", doc, "Done");
    const doneControl = doneCell.querySelector(".is-done") as HTMLElement;
    assert.exists(doneControl);
    assert.equal(doneControl.textContent, "✓");

    let bubbled = false;
    todoCell.addEventListener("click", () => {
      bubbled = true;
    });
    todoControl.click();
    assert.equal(clicked, 1);
    assert.isFalse(bubbled);
  });

  it("lazily fetches task status and toggles todo -> done on click", async function () {
    let remoteStatus: "todo" | "done" = "todo";
    const refreshed: number[][] = [];
    const tasks = {
      getTask: async (guid: string): Promise<FeishuTaskStatus> => ({
        guid,
        status: remoteStatus,
      }),
      setTaskCompleted: async (
        guid: string,
        completed: boolean,
      ): Promise<FeishuTaskStatus> => {
        remoteStatus = completed ? "done" : "todo";
        return { guid, status: remoteStatus };
      },
    };
    const item = {
      id: 9001,
      libraryID: Zotero.Libraries.userLibraryID,
      key: "TASKTEST",
      getField: () => "Sample Paper",
    } as unknown as Zotero.Item;

    const service = new TaskStatusService({
      oauth: { isAuthorized: () => true, missingTaskScopes: () => [] },
      tasks,
      resolveTaskGuid: () => SAMPLE_GUID,
      refreshItems: (ids) => refreshed.push(ids),
      confirm: () => true,
      alert: () => {},
    });

    assert.equal(service.cellData(item), "loading");
    await Zotero.Promise.delay(20);
    assert.equal(service.cellData(item), "todo");
    assert.isAbove(refreshed.length, 0);

    await service.toggleTask(item, SAMPLE_GUID, true, null);
    assert.equal(remoteStatus, "done");
    assert.equal(service.cellData(item), "done");

    await service.toggleTask(item, SAMPLE_GUID, false, null);
    assert.equal(remoteStatus, "todo");
    assert.equal(service.cellData(item), "todo");
  });

  it("awaits credentials.ready before reading tokens in OAuthService.getAccessToken", async function () {
    let loaded = false;
    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = () => {
        loaded = true;
        resolve();
      };
    });
    const oauth = new OAuthService(
      undefined,
      {
        ready: () => readyPromise,
        getTokens: () =>
          loaded
            ? {
                accessToken: "fresh-token",
                refreshToken: "refresh-token",
                expiresAt: Date.now() + 3_600_000,
                refreshExpiresAt: Date.now() + 86_400_000,
                scope: FEISHU_SCOPES.join(" "),
              }
            : undefined,
      } as any,
      { requestToken: async () => ({}), now: () => Date.now() },
    );

    const tokenPromise = oauth.getAccessToken();
    resolveReady();
    assert.equal(await tokenPromise, "fresh-token");
  });

  it("reads annotation history without blocking behind an active sync queue", async function () {
    const sampleHistory = [
      {
        time: "2026-12-16T00:00:00.000Z",
        itemKey: "ABCD1234",
        title: "Sample",
        outcome: "unchanged",
        details: [],
        errors: [],
      },
    ];
    const service = new NativeAnnotationService(
      { isAuthorized: () => true, missingAnnotationScopes: () => [] } as any,
      {} as any,
      {
        load: async () => ({
          ...emptyAnnotationState(),
          history: sampleHistory,
        }),
        save: async () => {},
      },
    );
    (service as any).tail = new Promise<void>(() => {});
    const history = await service.history();
    assert.deepEqual(history, sampleHistory);
  });

  it("registers the Feishu task status column with Zotero ItemTreeManager", function () {
    const plugin = Zotero[config.addonInstance] as any;
    assert.isTrue(plugin.taskStatus.isRegistered);
    assert.isTrue(
      Zotero.ItemTreeManager.isCustomColumn(
        Zotero.getMainWindow().CSS.escape(`${config.addonID}-feishuTaskStatus`),
      ),
    );
  });
});
