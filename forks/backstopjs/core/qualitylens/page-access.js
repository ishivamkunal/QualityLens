"use strict";
module.exports = async function assertPageAccess(page, status) {
  const content = await page.evaluate(() => ({
    title: document.title.trim(),
    heading: document.querySelector('h1')?.textContent?.trim() || '',
    denialBody: (document.body?.innerText || '').length < 6000 && /errors\.edgesuite\.net|you (?:do not|don't) have permission to access|access to this page has been denied/i.test(document.body?.innerText || ''),
  }));
  if ((status >= 400) || (/^(access denied|request blocked|forbidden|access to this page has been denied)$/i.test(content.title || content.heading) && content.denialBody)) {
    const error = new Error(`Website access/capture failed${status ? ' (HTTP ' + status + ')' : ''}: ${content.title || content.heading || 'HTTP error'}. Check site access, credentials or the site's WAF allowlist; this page cannot be used as visual evidence.`);
    error.code = 'PAGE_ACCESS_DENIED';
    throw error;
  }
  return { status: status || null, title: content.title };
};
