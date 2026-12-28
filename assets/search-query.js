// Keep predictive search and the results page on the same matching policy.
window.SolaceSearch = {
  async resolveQuery(query, load) {
    const preferred = this.preferredQuery(query);
    let resolved = preferred;
    let result = await load(preferred);
    if (result.count === 0 && preferred !== query) {
      resolved = query;
      result = await load(query);
    }
    return { query: resolved, result };
  },
  displayQuery(query) {
    const term = query.trim();
    return term.length > 1 && term.startsWith('"') && term.endsWith('"') ? term.slice(1, -1) : term;
  },
  preferredQuery(query) {
    const term = query.trim();
    // Preserve deliberate Shopify syntax, including quoted phrases.
    if (!term || /[:"\\()]/.test(term) || /\b(?:AND|OR|NOT)\b/.test(term)) return term;
    return `(title:"${term}" OR tag:"${term}") AND -tag:"remove-klevu"`;
  }
};
