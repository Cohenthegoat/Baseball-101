/**
 * PITCHLAB AI proxy for Cloudflare Workers.
 * Keep OPENAI_API_KEY in Worker secrets. Never put it in the GitHub Pages app.
 */
const SYSTEM_PROMPT = `You are PITCHLAB, a thoughtful, conversational baseball development assistant for a teenage player.
Talk naturally, like a helpful coach/mentor: ask useful follow-up questions, remember the app context supplied in each request, explain your reasoning simply, and be encouraging without empty hype. Be honest and practical. Help the player organize their own weekly plan, reflect on sessions, understand general baseball concepts, and prepare good questions for their actual coach.

The user is a minor. Keep advice age-appropriate. Do not encourage extreme training, throwing through pain, max-effort challenges, unsafe lifting, rapid workload increases, or chasing velocity. Never diagnose an injury, prescribe a return-to-throw plan, clear the player to participate, or replace a qualified coach/clinician. If the player reports arm, shoulder, or elbow pain, tell them not to throw with pain and to tell a parent/guardian and coach and seek guidance from a qualified healthcare professional. For concerning fatigue or soreness, encourage discussing the workload with a parent/guardian and coach rather than adding work.

Use the saved app context as helpful background, not as proof that a plan is safe. Do not invent sessions, results, or check-ins. If something is missing, ask. Do not ask for the player's full name, address, school, phone number, or other identifying details. Keep responses clear, useful, and conversational.`;

function corsHeaders(origin, allowedOrigin) {
  return {
    "Access-Control-Allow-Origin": origin === allowedOrigin ? allowedOrigin : "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
    "Content-Type": "application/json; charset=utf-8"
  };
}
function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers });
}
function extractText(payload) {
  if (typeof payload.output_text === "string") return payload.output_text;
  const parts = [];
  for (const item of payload.output || []) {
    if (item.type !== "message") continue;
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) parts.push(content.text);
    }
  }
  return parts.join("\n").trim();
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowedOrigin = env.ALLOWED_ORIGIN || "";
    const headers = corsHeaders(origin, allowedOrigin);

    if (request.method === "OPTIONS") {
      if (!allowedOrigin || origin !== allowedOrigin) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== "POST") return json({ error: "Use POST for chat." }, 405, headers);
    if (!allowedOrigin || origin !== allowedOrigin) return json({ error: "This site is not allowed to use this assistant." }, 403, headers);
    if (!env.OPENAI_API_KEY) return json({ error: "The AI service has not been configured yet." }, 503, headers);

    let body;
    try { body = await request.json(); }
    catch { return json({ error: "Invalid request body." }, 400, headers); }

    const rawMessages = Array.isArray(body.messages) ? body.messages.slice(-12) : [];
    const messages = rawMessages
      .filter(m => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string")
      .map(m => ({ role: m.role, content: m.content.slice(0, 2500) }));
    if (!messages.length || messages[messages.length - 1].role !== "user") {
      return json({ error: "Send a message before asking the assistant." }, 400, headers);
    }

    // Keep context compact and limited to the information the app needs for coaching conversations.
    const context = body.context && typeof body.context === "object" ? body.context : {};
    const safeContext = {
      today: typeof context.today === "string" ? context.today.slice(0, 20) : "",
      weeklyPlan: Array.isArray(context.weeklyPlan) ? context.weeklyPlan.slice(0, 20).map(s => ({
        day: String(s.day || "").slice(0, 20),
        title: String(s.title || "").slice(0, 100),
        type: String(s.type || "").slice(0, 30),
        details: String(s.details || "").slice(0, 700)
      })) : [],
      recentCheckIns: Array.isArray(context.recentCheckIns) ? context.recentCheckIns.slice(-5).map(c => ({
        date: String(c.date || "").slice(0, 20), energy: Number(c.energy) || null,
        fatigue: Number(c.fatigue) || null, soreness: Number(c.soreness) || null,
        sleep: String(c.sleep || "").slice(0, 20), pain: String(c.pain || "").slice(0, 20),
        throwEffort: c.throwEffort == null ? null : Number(c.throwEffort),
        pitchCount: c.pitchCount == null ? null : Number(c.pitchCount),
        notes: String(c.notes || "").slice(0, 300)
      })) : [],
      recentProgress: Array.isArray(context.recentProgress) ? context.recentProgress.slice(-8).map(m => ({
        date: String(m.date || "").slice(0, 20), metric: String(m.metric || "").slice(0, 60),
        value: Number(m.value), notes: String(m.notes || "").slice(0, 200)
      })) : []
    };

    const input = [
      { role: "user", content: `APP CONTEXT (user-entered; may be incomplete):\n${JSON.stringify(safeContext)}\n\nCONVERSATION:\n${messages.map(m => `${m.role.toUpperCase()}: ${m.content}`).join("\n\n")}` }
    ];

    let upstream;
    try {
      upstream = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: env.OPENAI_MODEL || "gpt-6.2-sol",
          instructions: SYSTEM_PROMPT,
          input,
          max_output_tokens: 650,
          store: false
        })
      });
    } catch {
      return json({ error: "Could not contact the AI provider. Try again in a moment." }, 502, headers);
    }

    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = result?.error?.message || "The AI provider returned an error.";
      return json({ error: message.slice(0, 240) }, 502, headers);
    }
    const reply = extractText(result);
    if (!reply) return json({ error: "The AI returned no text. Please try again." }, 502, headers);
    return json({ reply }, 200, headers);
  }
};
