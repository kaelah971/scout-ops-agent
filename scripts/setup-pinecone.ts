// One-time: create the Pinecone document index SCOUT uses for incident memory.
// Usage: PINECONE_API_KEY=... node scripts/setup-pinecone.ts [index-name]
// Prints the index host to put in PINECONE_INDEX_HOST.
const key = process.env.PINECONE_API_KEY;
if (!key) {
  console.error("Set PINECONE_API_KEY");
  process.exit(1);
}
const name = process.argv[2] ?? "scout-incidents";
const headers = { "Api-Key": key, "Content-Type": "application/json", "X-Pinecone-Api-Version": "2026-07" };

const create = await fetch("https://api.pinecone.io/indexes", {
  method: "POST",
  headers,
  body: JSON.stringify({
    name,
    deployment: { deployment_type: "managed", cloud: "aws", region: "us-east-1" }, // Starter plan: aws us-east-1 only
    schema: { fields: { summary: { type: "string", full_text_search: { language: "en" }, embed: {} } } },
  }),
});
if (create.status === 409) console.log(`Index "${name}" already exists.`);
else if (!create.ok) {
  console.error(`Create failed: HTTP ${create.status} ${await create.text()}`);
  process.exit(1);
} else console.log(`Creating index "${name}"…`);

for (let i = 0; i < 60; i++) {
  const r = await fetch(`https://api.pinecone.io/indexes/${name}`, { headers });
  const j = (await r.json()) as any;
  if (j?.status?.ready) {
    console.log(`Ready. PINECONE_INDEX_HOST=${j.host}`);
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 2000));
}
console.error("Timed out waiting for the index to become ready.");
process.exit(1);
