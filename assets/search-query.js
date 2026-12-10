// Keep predictive search and the results page on the same matching policy.
window.SolaceSearch = {
  productQuery(query) {
    return `(${query}) AND -tag:"remove-klevu"`;
  },
  displayQuery(query) {
    const term = query.trim();
    return term.length > 1 && term.startsWith('"') && term.endsWith('"') ? term.slice(1, -1) : term;
  },
  preferredQuery(query) {
    const term = query.trim();
    // Preserve deliberate Shopify syntax, including quoted phrases.
    if (!term || /[:"\\()]/.test(term) || /\b(?:AND|OR|NOT)\b/.test(term)) return term;
    return `title:"${term}" OR tag:"${term}"`;
  }
};
