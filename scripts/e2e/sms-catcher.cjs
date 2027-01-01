// Private test copy only: answers in place of Mobile Sasa and records each SMS. Never used on a real server.
const fs = require('node:fs');
const OUT = process.env.SMS_CATCHER_FILE;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://api.mobilesasa.com/')) {
    const body = JSON.parse(init.body);
    fs.appendFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), to: body.phone, sender: body.senderID, text: body.message }) + '\n');
    return new Response(JSON.stringify({ status: true, responseCode: '0200', message: 'Accepted', messageId: 'TEST-' + Date.now() }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, init);
};
