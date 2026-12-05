import "@testing-library/jest-dom/vitest";

// jsdom has no scrolling: pages that scroll in their own column call these.
if (typeof Element !== "undefined" && !Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
