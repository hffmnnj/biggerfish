// Preloaded only by limits.test.ts: no outbound provider calls.
globalThis.fetch = (async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === "api.exa.ai") {
    return Response.json({ results: [{ url: "https://example.com/", title: "Example", snippet: "Alpha" }] });
  }
  if (url.hostname !== "openrouter.ai") throw new Error("unexpected fixture endpoint");
  const payload = JSON.parse(String(init?.body)) as {
    model: string;
    tools?: unknown[];
    messages: { role: string; content?: string }[];
  };
  const judge = payload.messages[0]?.content?.startsWith("You are an independent");
  const toolMessages = payload.messages.filter(message => message.role === "tool").length;
  const message = judge
    ? { content: JSON.stringify({ correct: true, matched_expected: ["Alpha"], missing_expected: [], incorrect_extra: [], reason: "Exact match" }) }
    : payload.tools
    ? { tool_calls: [{ id: `tool-${toolMessages}`, type: "function", function: { name: "web_search", arguments: '{"query":"Alpha"}' } }] }
    : { content: "Alpha" };
  return Response.json({
    model: payload.model, provider: "OpenAI", choices: [{ message: { role: "assistant", ...message }, finish_reason: !judge && payload.tools ? "tool_calls" : "stop" }],
  });
}) as typeof fetch;
