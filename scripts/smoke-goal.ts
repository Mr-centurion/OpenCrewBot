const baseUrl = (process.env.OPENCREWBOT_URL || "http://127.0.0.1:3000").replace(/\/$/, "");

async function main() {
  let label = "MOCK";
  try {
    const bootstrapResponse = await fetch(`${baseUrl}/api/bootstrap`);
    if (!bootstrapResponse.ok) throw new Error(`Bootstrap returned HTTP ${bootstrapResponse.status}`);
    const bootstrap = await bootstrapResponse.json();
    label = bootstrap.status?.mock ? "MOCK" : "LIVE";
  } catch (error) {
    console.error(`[${label}] Could not read active model mode: ${error instanceof Error ? error.message : String(error)}`);
  }

  console.log(`[${label}] Posting smoke goal to ${baseUrl}/api/goals`);
  try {
    const response = await fetch(`${baseUrl}/api/goals`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ goal: "Research MeetUniversity's competitors" }),
    });
    const result = await response.json();
    if (!response.ok) {
      console.error(`[${label}] Planner validation/API error (HTTP ${response.status}):`);
      console.error(JSON.stringify(result, null, 2));
      process.exitCode = 1;
      return;
    }
    console.log(`[${label}] Plan created; nothing was approved:`);
    console.log(JSON.stringify(result.goal ?? result, null, 2));
  } catch (error) {
    console.error(`[${label}] Smoke request failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

void main();
