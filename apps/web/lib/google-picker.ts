export type PickerFolder = { id: string; name: string };

type PickerSession = {
  accessToken: string;
  clientId: string;
  developerKey: string;
  appId?: string;
};

type DocsViewInstance = {
  setIncludeFolders: (v: boolean) => DocsViewInstance;
  setSelectFolderEnabled: (v: boolean) => DocsViewInstance;
  setMimeTypes: (v: string) => DocsViewInstance;
  setMode: (mode: unknown) => DocsViewInstance;
  setParent: (parentId: string) => DocsViewInstance;
  setOwnedByMe: (owned: boolean) => DocsViewInstance;
};

declare global {
  interface Window {
    gapi?: {
      load: (name: string, cb: () => void) => void;
    };
    google?: {
      picker: {
        DocsView: new (viewId?: unknown) => DocsViewInstance;
        ViewId: { DOCS: unknown; FOLDERS: unknown; DOCS_IMAGES: unknown };
        DocsViewMode: { GRID: unknown; LIST: unknown };
        PickerBuilder: new () => {
          addView: (view: unknown) => unknown;
          setOAuthToken: (token: string) => unknown;
          setDeveloperKey: (key: string) => unknown;
          setAppId: (id: string) => unknown;
          setCallback: (cb: (data: PickerCallbackData) => void) => unknown;
          setTitle: (title: string) => unknown;
          enableFeature: (feature: unknown) => unknown;
          setSize: (width: number, height: number) => unknown;
          build: () => { setVisible: (v: boolean) => void };
        };
        Feature: { MULTISELECT_ENABLED: unknown; NAV_HIDDEN: unknown };
        Action: { PICKED: string; CANCEL: string };
        Response: {
          ACTION: string;
          DOCUMENTS: string;
        };
        Document: { ID: string; NAME: string; MIME_TYPE: string };
      };
    };
  }
}

type PickerCallbackData = {
  [key: string]: unknown;
  action?: string;
  docs?: Array<{ id: string; name: string; mimeType?: string }>;
};

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${src}"]`,
    );
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () =>
        reject(new Error(`Failed to load ${src}`)),
      );
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

async function ensurePickerApi(): Promise<void> {
  await loadScript('https://apis.google.com/js/api.js');
  await new Promise<void>((resolve, reject) => {
    if (!window.gapi?.load) {
      reject(new Error('Google API loader unavailable'));
      return;
    }
    window.gapi.load('picker', () => resolve());
  });
}

export function canUseGooglePicker(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_GOOGLE_API_KEY?.trim() &&
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim(),
  );
}

/**
 * Opens Google's folder browser (navigate My Drive like Drive UI).
 * User picks one or more folders; nested contents are synced later by the worker.
 */
export async function openGoogleFolderPicker(
  session: PickerSession,
): Promise<PickerFolder[] | null> {
  if (!session.developerKey || !session.accessToken) {
    throw new Error('Picker session is incomplete');
  }
  await ensurePickerApi();
  if (!window.google?.picker) {
    throw new Error('Google Picker failed to initialize');
  }

  const picker = window.google.picker;
  return new Promise((resolve, reject) => {
    try {
      // FOLDERS view = browse hierarchy, not a flat dump of every folder.
      const myDriveView = new picker.DocsView(picker.ViewId.FOLDERS)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(true)
        .setMode(picker.DocsViewMode.LIST)
        .setParent('root');

      // Shared-with-me style folder browse (still hierarchical).
      const sharedView = new picker.DocsView(picker.ViewId.FOLDERS)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(true)
        .setMode(picker.DocsViewMode.LIST)
        .setOwnedByMe(false);

      const builder = new picker.PickerBuilder()
        .addView(myDriveView)
        .addView(sharedView)
        .enableFeature(picker.Feature.MULTISELECT_ENABLED)
        .setOAuthToken(session.accessToken)
        .setDeveloperKey(session.developerKey)
        .setTitle('Choose folders to sync')
        .setSize(1050, 650)
        .setCallback((data: PickerCallbackData) => {
          const action = String(
            data[picker.Response.ACTION] ?? data.action ?? '',
          );
          if (action === picker.Action.CANCEL) {
            resolve(null);
            return;
          }
          if (action !== picker.Action.PICKED) return;
          const docs = (data[picker.Response.DOCUMENTS] ??
            data.docs ??
            []) as Array<Record<string, string>>;
          const folders = docs
            .map((doc) => ({
              id: String(doc[picker.Document.ID] ?? doc.id ?? ''),
              name: String(doc[picker.Document.NAME] ?? doc.name ?? ''),
            }))
            .filter((folder) => folder.id && folder.name);
          resolve(folders);
        });

      if (session.appId) {
        builder.setAppId(session.appId);
      }

      builder.build().setVisible(true);
    } catch (error) {
      reject(error instanceof Error ? error : new Error('Picker failed'));
    }
  });
}
