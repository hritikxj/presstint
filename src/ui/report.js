// Print warnings and check details from a conversion report. Shared by the web app and the Figma plugin; runs
// after src/ui/engine.js in the same module and reads the page's state.paper and plural().
function printWarnings(r) {
  const issues = [];
  const pages = r.checks?.pages || [];
  const affected = (test) => pages.flatMap((p,i) => test(p) ? [i+1] : []);
  const where = ids => 'Page' + (ids.length > 1 ? 's ' : ' ') + ids.slice(0,5).join(', ') + (ids.length > 5 ? '…' : '');
  if (r.clean === false) issues.push('Some parts of this PDF couldn’t be converted. Try PDF/X-1a in Print settings.');
  if (!r.embedded) issues.push('Your file has no colour profile. Ask your print shop if they need one.');
  const invalid = affected(p => p.invalid);
  if (invalid.length) issues.push(where(invalid) + ' — the cut lines look wrong. Check the page edges in your design app.');
  const low = affected(p => p.dpi != null && p.dpi < 250);
  if (low.length) issues.push(where(low) + ' — some images may look blurry in print. Use sharper originals if possible.');
  if (r.checks?.fonts.length) {
    // Subset fonts are named like "ABCDEF+Helvetica"; show the plain name, once.
    const names = [...new Set(r.checks.fonts.map((n) => n.replace(/^[A-Z]{6}\+/, '')))];
    const list = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
    issues.push(names.length === 1
      ? `Font “${names[0]}” isn’t in this PDF. Export again with fonts embedded.`
      : `${names.length} fonts aren’t in this PDF (${list}). Export again with fonts embedded.`);
  }
  if (r.dpi < 250) issues.push('This image may look blurry at this size. Choose a smaller width in Print settings.');
  if (r.ink > Math.round(C.profile(state.paper).tac * 100 / 255)) issues.push('Some areas may use too much ink. Ask your print shop to check the file.');
  if (r.unknownProfile) issues.push('We couldn’t read the original colour settings. Compare the colours with your original.');
  if (r.lostTransparency) issues.push('Some transparent areas may now be visible. Check the downloaded PDF.');
  if (r.checks?.partial) issues.push('We couldn’t check every page. Review the downloaded PDF before printing.');
  return issues;
}
// A PDF where nothing had to change: no colours, images, gradients or transparency groups were converted.
function alreadyCmyk(r) {
  return !!r.checks && !r.flat && r.clean !== false &&
    !(r.colours || r.images || r.shadings || r.other || r.groups || r.masksToClips);
}
function checkDetails(r) {
  const lines = [];
  if (r.checks) {
    const pages = r.checks.pages;
    const sizes = new Set(pages.filter(p => p.width).map(p => p.width + ' × ' + p.height + ' mm'));
    if (sizes.size) lines.push('Page size after cutting · ' + [...sizes].slice(0,3).join(', ') + (sizes.size > 3 ? '…' : ''));
    const count = pages.filter(p => p.trim).length;
    lines.push('Cut line specified on ' + count + ' of ' + pages.length + ' pages.');
    const bleed = pages.reduce((v,p) => p.bleed == null ? v : Math.min(v,p.bleed), Infinity);
    lines.push(pages.some(p => p.bleed == null) ? 'Bleed unspecified on ' + (pages.every(p=>p.bleed == null) ? 'all pages.' : 'some pages.') : 'Smallest declared bleed · ' + bleed + ' mm');
    const dpi = pages.reduce((v,p) => Math.min(v,p.dpi ?? Infinity),Infinity);
    if (isFinite(dpi)) lines.push('Lowest image resolution · ' + dpi + ' dpi');
    if (r.checks.fonts.length) lines.push('Fonts to check · ' + r.checks.fonts.slice(0,5).join(', '));
  }
  if (r.images) lines.push(plural(r.images,'image') + ' converted.');
  if (r.greyImages) lines.push(plural(r.greyImages,'image') + ' converted using black ink only.');
  if (r.masksToClips) lines.push('Image crops were adjusted to keep their shape when printed.');
  if (r.warnings) lines.push(...r.warnings);
  if (r.unsupported?.length) lines.push('Parts left unchanged · ' + r.unsupported.join(', '));
  if (r.outOfRange > .02) lines.push('About ' + Math.round(r.outOfRange*100) + '% of the image may look different in print. Use Compare to see the changes.');
  if (r.alpha) lines.push('Transparent areas were placed on white.');
  lines.push(r.embedded ? 'Colour profile included.' : 'Colour profile unavailable.');
  lines.push('Peak ink ' + (r.checks && !r.flat ? 'in checked colours' : 'before compression') + ' · ' + (r.ink || !r.checks || r.flat ? r.ink + '%' : 'Unknown'));
  if (r.checks && !r.flat) lines.push(r.inkPartial ? 'Some images and overlapping inks could not be measured.' : 'Overlapping inks may use more.');
  return lines;
}
