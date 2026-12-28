/**
 * Hand-written semantic CSS for the M06 three-pane internal editorial workspace.
 * Zero external CSS frameworks, zero remote fonts or images.
 *
 * Accessibility guarantees (§11):
 * - WCAG 2.1 AA contrast ratios (>= 4.5:1 body text, >= 3:1 UI borders/controls)
 * - Visible high-contrast keyboard focus outlines (:focus-visible)
 * - Skip links visible on keyboard focus
 * - Responsive 3-column grid at >=900px collapsing to strict single-column
 *   order Source -> Preview -> Inspector below 900px (and at 200% zoom on 1280px)
 * - High contrast (@media (prefers-contrast: more) and (forced-colors: active))
 * - Reduced motion (@media (prefers-reduced-motion: reduce))
 */
export const EDITORIAL_CSS = `
:root {
  --bg-page: #f6f7f9;
  --bg-surface: #ffffff;
  --bg-subtle: #eef1f5;
  --bg-code: #f4f6f8;
  --text-primary: #111827;
  --text-secondary: #374151;
  --border-default: #6b7280;
  --border-subtle: #cbd5e1;
  --accent-primary: #0f4c81;
  --accent-primary-hover: #0a365c;
  --accent-contrast: #ffffff;
  --focus-ring: #b91c1c;
  --banner-draft-bg: #fff3cd;
  --banner-draft-border: #8a5300;
  --banner-draft-text: #3d2400;
  --banner-approved-bg: #e6f4ea;
  --banner-approved-border: #14532d;
  --banner-approved-text: #0f3d21;
  --banner-error-bg: #fde8e8;
  --banner-error-border: #991b1b;
  --banner-error-text: #7f1d1d;
  --badge-hard-bg: #fee2e2;
  --badge-hard-text: #7f1d1d;
  --badge-soft-bg: #fef3c7;
  --badge-soft-text: #78350f;
  --badge-ok-bg: #dcfce7;
  --badge-ok-text: #14532d;
  --badge-muted-bg: #e5e7eb;
  --badge-muted-text: #1f2937;
  --font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  font-size: 100%;
  line-height: 1.5;
}

body {
  margin: 0;
  background-color: var(--bg-page);
  color: var(--text-primary);
  font-family: var(--font-sans);
  overflow-wrap: break-word;
}

:focus-visible {
  outline: 3px solid var(--focus-ring);
  outline-offset: 2px;
}

.skip-links {
  position: relative;
  z-index: 1000;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0.25rem 0.75rem;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
}

.skip-link {
  position: absolute;
  left: -9999px;
  top: auto;
  width: 1px;
  height: 1px;
  overflow: hidden;
  padding: 0.5rem 0.75rem;
  background: var(--accent-primary);
  color: var(--accent-contrast);
  font-weight: 700;
  text-decoration: none;
  border-radius: 4px;
}

.skip-link:focus,
.skip-link:focus-visible {
  position: static;
  width: auto;
  height: auto;
  overflow: visible;
}

.editorial-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  background: var(--bg-surface);
  border-bottom: 2px solid var(--border-default);
}

.editorial-header-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
}

.editorial-header-title {
  margin: 0;
  font-size: 1.125rem;
  font-weight: 700;
}

.editorial-status-region {
  padding: 0.5rem 1rem;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  font-size: 0.9375rem;
}

.editorial-status-region:empty {
  display: none;
}

.editorial-error-summary {
  margin: 0.75rem 1rem 0;
  padding: 0.75rem 1rem;
  background: var(--banner-error-bg);
  border: 2px solid var(--banner-error-border);
  color: var(--banner-error-text);
  border-radius: 4px;
}

.editorial-error-summary h2 {
  margin: 0 0 0.5rem;
  font-size: 1rem;
}

.editorial-error-summary ul {
  margin: 0;
  padding-left: 1.25rem;
}

/* Single-column default (<900px and 200% zoom at 1280px): Source -> Preview -> Inspector */
.editorial-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  padding: 1rem;
  align-items: start;
}

/* Three-pane desktop layout at >=900px */
@media (min-width: 900px) {
  .editorial-workspace {
    grid-template-columns: minmax(0, 22rem) minmax(0, 1.35fr) minmax(0, 24rem);
  }
}

.editorial-pane {
  min-width: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: 4px;
  padding: 1rem;
}

.editorial-pane > h2 {
  margin: 0 0 0.75rem;
  font-size: 1.0625rem;
  border-bottom: 1px solid var(--border-subtle);
  padding-bottom: 0.375rem;
}

.banner-unapproved-draft {
  padding: 0.75rem 1rem;
  margin-bottom: 1rem;
  background: var(--banner-draft-bg);
  border: 2px solid var(--banner-draft-border);
  color: var(--banner-draft-text);
  font-weight: 700;
  border-radius: 4px;
}

.banner-internal-approved {
  padding: 0.75rem 1rem;
  margin-bottom: 1rem;
  background: var(--banner-approved-bg);
  border: 2px solid var(--banner-approved-border);
  color: var(--banner-approved-text);
  font-weight: 700;
  border-radius: 4px;
}

.badge {
  display: inline-block;
  padding: 0.125rem 0.5rem;
  border: 1px solid currentColor;
  border-radius: 3px;
  font-size: 0.8125rem;
  font-weight: 700;
  line-height: 1.3;
  vertical-align: middle;
}

.badge-hard {
  background: var(--badge-hard-bg);
  color: var(--badge-hard-text);
}

.badge-soft {
  background: var(--badge-soft-bg);
  color: var(--badge-soft-text);
}

.badge-ok {
  background: var(--badge-ok-bg);
  color: var(--badge-ok-text);
}

.badge-muted {
  background: var(--badge-muted-bg);
  color: var(--badge-muted-text);
}

.meta-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem 0.875rem;
  margin: 0 0 0.75rem;
  padding: 0;
  list-style: none;
  font-size: 0.875rem;
  color: var(--text-secondary);
}

.section-nav {
  margin-bottom: 1rem;
  padding: 0.5rem;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
}

.section-nav ul {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  margin: 0.375rem 0 0;
  padding: 0;
  list-style: none;
}

.section-nav a {
  display: inline-block;
  padding: 0.25rem 0.5rem;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: 3px;
  color: var(--accent-primary);
  font-size: 0.8125rem;
  text-decoration: underline;
}

.source-tree-list,
.evidence-list,
.blocker-list,
.decision-history-list,
.notes-list {
  margin: 0.5rem 0 1rem;
  padding: 0;
  list-style: none;
}

.source-tree-item,
.evidence-item,
.blocker-item,
.field-card,
.decision-history-item,
.note-item {
  padding: 0.625rem;
  margin-bottom: 0.5rem;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background: var(--bg-surface);
}

.field-card[data-selected="true"] {
  border: 2px solid var(--accent-primary);
  background: var(--bg-subtle);
}

.source-code-viewer {
  margin: 0.5rem 0;
  padding: 0.75rem;
  background: var(--bg-code);
  border: 1px solid var(--border-default);
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.45;
  overflow-x: auto;
  white-space: pre;
}

.source-line {
  display: block;
}

.source-line-number {
  display: inline-block;
  min-width: 3rem;
  padding-right: 0.75rem;
  color: var(--text-secondary);
  user-select: none;
  text-align: right;
}

.notice-box {
  padding: 0.625rem 0.75rem;
  margin: 0.5rem 0;
  border: 1px solid var(--border-default);
  border-radius: 4px;
  background: var(--bg-subtle);
  font-size: 0.875rem;
}

fieldset {
  margin: 0 0 0.875rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--border-default);
  border-radius: 4px;
}

legend {
  padding: 0 0.25rem;
  font-weight: 700;
  font-size: 0.875rem;
}

label {
  display: block;
  margin-bottom: 0.375rem;
  font-size: 0.875rem;
}

.radio-option,
.checkbox-option {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin-bottom: 0.375rem;
}

input[type="text"],
input[type="number"],
select,
textarea {
  width: 100%;
  max-width: 100%;
  padding: 0.375rem 0.5rem;
  border: 1px solid var(--border-default);
  border-radius: 3px;
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
}

.order-input {
  width: 4.5rem;
}

button,
.btn {
  display: inline-block;
  padding: 0.4375rem 0.875rem;
  border: 2px solid var(--accent-primary);
  border-radius: 4px;
  background: var(--accent-primary);
  color: var(--accent-contrast);
  font: inherit;
  font-size: 0.875rem;
  font-weight: 700;
  cursor: pointer;
  text-decoration: none;
}

button:hover:not(:disabled),
.btn:hover {
  background: var(--accent-primary-hover);
}

button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.btn-secondary {
  background: var(--bg-surface);
  color: var(--accent-primary);
}

.btn-danger {
  border-color: var(--banner-error-border);
  background: var(--banner-error-border);
  color: var(--accent-contrast);
}

.action-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

@media (prefers-contrast: more) {
  :root {
    --bg-page: #ffffff;
    --bg-surface: #ffffff;
    --bg-subtle: #ffffff;
    --text-primary: #000000;
    --text-secondary: #000000;
    --border-default: #000000;
    --border-subtle: #000000;
    --accent-primary: #000080;
    --focus-ring: #000000;
  }

  .editorial-pane,
  .field-card,
  .blocker-item,
  .source-tree-item {
    border-width: 2px;
  }
}

@media (forced-colors: active) {
  :focus-visible {
    outline: 3px solid Highlight;
  }

  .badge,
  .banner-unapproved-draft,
  .banner-internal-approved,
  .editorial-error-summary {
    border: 2px solid CanvasText;
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`.trim();
