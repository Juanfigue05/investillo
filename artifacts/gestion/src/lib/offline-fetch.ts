type FormDataOffline = {
  __investilloFormData: true;
  entries: Array<[string, string | Blob, string?]>;
};

type BodyOffline =
  | FormDataOffline
  | { __investilloBody: "text"; contentType: string; value: string }
  | { __investilloNoBody: true }
  | unknown;

function isApiMutation(request: Request) {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return false;
  const url = new URL(request.url);
  return (
    url.origin === window.location.origin && /^\/api(?:\/|$)/.test(url.pathname)
  );
}

let installed = false;

export function instalarIdentificadorOperacionApi() {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const fetchOriginal = window.fetch.bind(window);
  window.fetch = (input, init) => {
    let request: Request;
    try {
      request = new Request(input, init);
    } catch (error) {
      return Promise.reject(error);
    }

    if (!isApiMutation(request)) return fetchOriginal(input, init);

    const headers = new Headers(request.headers);
    if (!headers.has("x-operation-id")) {
      headers.set("X-Operation-Id", crypto.randomUUID());
    }
    return fetchOriginal(new Request(request, { headers }));
  };
}

export function reconstruirCuerpoOffline(payload: unknown): {
  body?: BodyInit;
  contentType?: string;
} {
  if (
    payload &&
    typeof payload === "object" &&
    "__investilloNoBody" in payload &&
    payload.__investilloNoBody === true
  ) {
    return {};
  }
  if (
    payload &&
    typeof payload === "object" &&
    "__investilloFormData" in payload &&
    payload.__investilloFormData === true &&
    "entries" in payload &&
    Array.isArray(payload.entries)
  ) {
    const formData = new FormData();
    for (const entry of payload.entries) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [key, value, filename] = entry as [string, string | Blob, string?];
      if (value instanceof Blob) {
        formData.append(key, value, filename);
      } else {
        formData.append(key, value);
      }
    }
    return { body: formData };
  }

  if (
    payload &&
    typeof payload === "object" &&
    "__investilloBody" in payload &&
    payload.__investilloBody === "text" &&
    "contentType" in payload &&
    typeof payload.contentType === "string" &&
    "value" in payload &&
    typeof payload.value === "string"
  ) {
    return {
      body: payload.value,
      contentType: payload.contentType,
    };
  }

  return {
    body: JSON.stringify(payload),
    contentType: "application/json",
  };
}
