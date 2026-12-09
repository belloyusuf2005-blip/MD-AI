// Run this alone to test: GEMINI_API_KEY=... node architecture/standalone.cjs
const express = require('express');
const { registerArchitecture } = require('./index.cjs');
const app = express();
registerArchitecture(app);
app.listen(process.env.PORT || 3000, () => console.log('Architecture assistant on /architecture'));
