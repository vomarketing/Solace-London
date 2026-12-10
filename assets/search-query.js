// Keep predictive search and the results page on the same matching policy.
window.SolaceSearch = {
  preferredQuery(query) {
    const term = query.trim();
    // Preserve deliberate Shopify syntax, including quoted phrases.
    if (!term || /[:"\\()]/.test(term) || /\b(?:AND|OR|NOT)\b/.test(term)) return term;
    return `title:"${term}" OR tag:"${term}"`;
  }
};
