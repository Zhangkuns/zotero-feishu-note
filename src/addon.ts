import { config } from "../package.json";
import hooks from "./hooks";
import { SyncService } from "./modules/syncService";
import { SyncStatusService } from "./modules/syncStatus";
import { TaskStatusService } from "./modules/taskStatus";
import { AnnotationObserver } from "./modules/annotationSync";
import { AnnotationImageReader } from "./modules/annotations/readerImages";
import { createZToolkit } from "./utils/ztoolkit";
import { PluginUpdates } from "./modules/pluginUpdates";

class Addon {
  public data: {
    alive: boolean;
    config: typeof config;
    // Env type, see build.js
    env: "development" | "production";
    initialized?: boolean;
    ztoolkit: ZToolkit;
    locale?: {
      current: any;
    };
    preferencePaneID?: string;
    prefs?: { window: Window; error?: unknown };
  };
  // Lifecycle hooks
  public hooks: typeof hooks;
  public sync: SyncService;
  public syncStatus: SyncStatusService;
  public taskStatus: TaskStatusService;
  public annotations: AnnotationObserver;
  public annotationImages: AnnotationImageReader;
  public updates: PluginUpdates;
  // APIs
  public api: object;

  constructor() {
    this.data = {
      alive: true,
      config,
      env: __env__,
      initialized: false,
      ztoolkit: createZToolkit(),
    };
    this.hooks = hooks;
    this.sync = new SyncService();
    this.syncStatus = new SyncStatusService();
    this.taskStatus = new TaskStatusService();
    this.annotations = new AnnotationObserver();
    this.annotationImages = new AnnotationImageReader();
    this.updates = new PluginUpdates();
    this.api = {};
  }
}

export default Addon;
