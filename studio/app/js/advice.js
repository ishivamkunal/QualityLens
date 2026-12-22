// What to do about a finding, in a sentence or two a site owner can act on.
// Read from what the finding already says (its check, title and detail), so it
// works for every run on disk, old ones included. Accessibility findings carry
// their own rule guidance and fix, so they get none here.

const STATUS = /HTTP (\d{3})/;

const LINKS = {
  broken: 'Change the link to the right address, or remove it. If the page it points to has moved, a redirect on that website fixes every link to it at once.',
  leak: 'This link goes to a staging, test or preview website that visitors should never reach. Change it to the live address.',
  signin: 'The linked page asks for a sign-in or turns away automated browsers, so QualityLens could not confirm that it works. Open it yourself: if it loads, mark this Accept risk and it will not be raised again.',
  limited: 'The linked website slowed QualityLens down to protect itself, so the link could not be confirmed. This is usually fine: open it yourself, and if it works, mark this Accept risk.',
  blocked: 'The linked website did not let QualityLens check this link. Open it yourself: if it works, mark this Accept risk and it will not be raised again.',
};

const CONSOLE = {
  'JavaScript exception': 'Part of the page’s code crashed, which can break buttons, forms or tracking. Send it to a developer: Copy as ticket includes the message and the page.',
  'Unhandled promise rejection': 'Part of the page’s code failed without handling the error, which can leave something half-loaded. Send it to a developer: Copy as ticket includes the message and the page.',
  'Failed request': 'The page asked for a file or an API that answered with an error. A developer should fix the address, or the server that answers it.',
  'Network failure': 'A request from the page never got an answer: it was blocked, offline or timed out. If it is an ad or analytics script that is blocked on purpose, mark it Accept risk.',
  'console.error()': 'The page’s code reported an error. It is often harmless, but worth sending to a developer if it shows up on every run.',
  'Insecure resource on a secure page': 'This https page loads something over plain http, which browsers block or warn about. Change that address to https.',
  'Blocked by Content Security Policy': 'The website’s security policy stopped the page from loading something. Either allow it in the policy, or stop loading it.',
  'Hydration mismatch': 'The page the server sent and the page the code builds do not match, so content can flicker or controls may not respond. A developer should look at it.',
};

export function adviceFor(f) {
  if (!f || f.engine === 'a11y') return '';
  const t = String(f.title || '');
  switch (f.engine) {
    case 'health':
      if (t === 'Page is down') return 'The page did not load. Open it in your browser: if it is down for everyone, tell whoever runs the website. If it only fails here, the website may be turning away automated browsers; see Access on New scan.';
      if (t.startsWith('Page was not tested')) return 'The website refused the browser, usually because of a sign-in, a firewall or bot protection. Set up the sign-in or password under Access on New scan, then run again.';
      return 'The page loaded, but something about it looks wrong (described above). Open the page replay to see what the browser saw.';
    case 'links': {
      if (t.startsWith('Broken link')) return LINKS.broken;
      if (t.startsWith('Link to a non-production')) return LINKS.leak;
      const code = Number((STATUS.exec(t) || [])[1]);
      if (code === 401 || code === 403) return LINKS.signin;
      if (code === 429 || code === 999) return LINKS.limited;
      return LINKS.blocked;
    }
    case 'images':
      if (t === 'Image is a soft 404') return 'The image address returns a web page instead of a picture, usually because the file was moved or deleted. Point it at the right file.';
      if (t === 'Image without alt text') return 'Add alt text that says what the image shows, so screen readers can describe it. If the image is only decoration, give it an empty alt (alt="").';
      return 'The image did not load, so visitors see an empty box. Fix the image address, or upload the missing file.';
    case 'console':
      return CONSOLE[t] || 'The page reported a problem while it loaded. Send it to a developer: Copy as ticket includes the message and the page.';
    case 'layout':
      return 'Part of the page overlaps something, is cut off or sits off screen at this screen size. Open the page replay to see it, then adjust the page’s styles for that width.';
    case 'audit':
      if (t.startsWith('Not audited')) return 'Lighthouse could not finish on this page, often because it took too long or needed a sign-in. Run again; if it keeps failing, leave Lighthouse off for this page.';
      return 'Open the Lighthouse report for this page. It lists what to improve, with the changes that matter most first.';
    case 'visual':
      return f.approveFile
        ? 'The page looks different from its saved baseline. If the change was intended, approve it below so later runs compare against it; if it wasn’t, it is a bug to fix.'
        : 'The two versions of this page look different here. If the difference is expected, mark it Accept risk; if not, it is a bug to fix.';
    default:
      return '';
  }
}
