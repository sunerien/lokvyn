export const host = "127.0.0.1:11434";
export const origin = "http://" + host;
export const endpoints = [
  { label: "Text chat", native: "/api/chat", openai: "/v1/chat/completions" },
  { label: "Embeddings", native: "/api/embed", openai: "/v1/embeddings" },
  { label: "List models", native: "/api/tags", openai: "/v1/models" },
] as const;

export type ApiRequest = {
  path: string;
  modelName?: string;
  digest?: string | null;
  input?: string;
};

export function example(
  { path, modelName, input }: ApiRequest,
  python: boolean,
) {
  const chat = path.endsWith("/chat") || path.endsWith("/chat/completions");
  const body = modelName
    ? chat
      ? {
          model: modelName,
          messages: [{ role: "user", content: input }],
          stream: false,
        }
      : { model: modelName, input }
    : null;
  if (!python) {
    const url = "curl --disable --noproxy '*' " + origin + path;
    if (!body) return url;
    // Preserve shell metacharacters inside a single quoted JSON argument.
    const json = JSON.stringify(body, null, 2).replaceAll("'", "'\"'\"'");
    return [
      url,
      "  -H 'Content-Type: application/json'",
      "  -d '" + json + "'",
    ].join(" \\\n");
  }
  const code = [
    "import http.client",
    "import json",
    "",
    "conn = http.client.HTTPConnection(" +
      JSON.stringify(host) +
      ", timeout=60)",
  ];
  if (body) {
    const payload = JSON.stringify(body, null, 4).replace(
      /"stream": false\n}/,
      '"stream": False\n}',
    );
    code.push(
      "payload = " + payload,
      'conn.request("POST", "' + path + '", json.dumps(payload),',
      '             {"Content-Type": "application/json"})',
    );
  } else code.push('conn.request("GET", "' + path + '")');
  code.push("print(json.load(conn.getresponse()))", "conn.close()");
  return code.join("\n");
}
