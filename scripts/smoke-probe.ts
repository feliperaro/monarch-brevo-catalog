import { probeAuth } from "../server/connect/authProbe";
const r = await probeAuth(process.argv[2] ?? "https://www.brevo.com");
console.log(JSON.stringify({ product: r.product, specUrls: r.specUrls.length, methods: r.methods.map(({ guidance, ...m }) => m) }, null, 1));
