import "./lib/env.js"; // must stay the first import
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 4000);
createApp().listen(port, () => {
  console.log(`school-erp-backend listening on :${port}`);
});
