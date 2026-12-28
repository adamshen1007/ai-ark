import { M06_CSRF_HEADER_NAME } from "./view-models.js";

export const M06_CONFLICT_FOCUS_STORAGE_KEY = "m06_conflict_focus_field" as const;

export interface ProgressiveCommandOutcomeV1 {
  readonly kind?: string;
  readonly code?: string;
}

function randomHex128(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

function canonicalJsonBrowser(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJsonBrowser(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJsonBrowser(record[key])}`)
    .join(",")}}`;
}

async function sha256HexBrowser(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readStringField(formData: FormData, name: string): string {
  const raw = formData.get(name);
  return typeof raw === "string" ? raw : "";
}

function readIntField(formData: FormData, name: string): number {
  return Number.parseInt(readStringField(formData, name), 10);
}

function readOptionalStringField(formData: FormData, name: string): string | null {
  const raw = readStringField(formData, name).trim();
  return raw.length > 0 ? raw : null;
}

export async function buildCommandPayloadFromForm(
  form: HTMLFormElement,
): Promise<{ readonly csrfToken: string; readonly payload: Record<string, unknown> }> {
  const commandKind = form.dataset.m06CommandForm ?? "";
  const formData = new FormData(form);
  const csrfToken = form.dataset.csrfToken ?? readStringField(formData, "csrfToken");

  if (commandKind === "logout") {
    return { csrfToken, payload: {} };
  }

  const requestId = `req_${randomHex128()}`;
  const idempotencyKey = `ui-${commandKind}-${randomHex128()}`;
  const base = {
    schemaVersion: "M06_COMMAND_V1",
    commandKind,
    requestId,
    idempotencyKey,
  };

  if (commandKind === "RecordFieldDecision") {
    const fieldKey = readStringField(formData, "fieldKey");
    const decision = readStringField(formData, "decision");
    let replacementOrNull: Record<string, unknown> | null = null;

    if (decision === "EDIT") {
      const checkedAtoms = new Set<string>();
      for (const value of formData.getAll("selectedAtomIds")) {
        if (typeof value === "string" && value.length > 0) checkedAtoms.add(value);
      }
      for (const value of formData.getAll("requiredAtomIds")) {
        if (typeof value === "string" && value.length > 0) checkedAtoms.add(value);
      }
      const ordered = Array.from(checkedAtoms).sort((left, right) => {
        const leftOrder = readIntField(formData, `atomOrder:${left}`);
        const rightOrder = readIntField(formData, `atomOrder:${right}`);
        return (
          (Number.isNaN(leftOrder) ? 999 : leftOrder) -
          (Number.isNaN(rightOrder) ? 999 : rightOrder)
        );
      });
      const rawJoinLiteral = readStringField(formData, "joinLiteralOrNull");
      const joinLiteral =
        ordered.length <= 1 || rawJoinLiteral.length === 0 ? null : rawJoinLiteral;
      const preimage = {
        schemaVersion: "M06_EDIT_PROGRAM_V1",
        fieldKey,
        selectedAtomIds: ordered,
        joinLiteralOrNull: joinLiteral,
      };
      const programFingerprint = await sha256HexBrowser(canonicalJsonBrowser(preimage));
      replacementOrNull = { ...preimage, programFingerprint };
    }

    return {
      csrfToken,
      payload: {
        ...base,
        reviewId: readStringField(formData, "reviewId"),
        fieldKey,
        decision,
        replacementOrNull,
        reasonCode: readStringField(formData, "reasonCode"),
        noteOrNull: readOptionalStringField(formData, "noteOrNull"),
        expectedReviewVersion: readIntField(formData, "expectedReviewVersion"),
        expectedDecisionSetVersion: readIntField(formData, "expectedDecisionSetVersion"),
        expectedFieldVersion: readIntField(formData, "expectedFieldVersion"),
      },
    };
  }

  if (commandKind === "AddReviewerNote") {
    return {
      csrfToken,
      payload: {
        ...base,
        reviewId: readStringField(formData, "reviewId"),
        scopeFieldKeyOrNull: readOptionalStringField(formData, "scopeFieldKeyOrNull"),
        scopeBlockerIdOrNull: readOptionalStringField(formData, "scopeBlockerIdOrNull"),
        body: readStringField(formData, "body"),
        expectedReviewVersion: readIntField(formData, "expectedReviewVersion"),
        expectedNoteSetVersion: readIntField(formData, "expectedNoteSetVersion"),
      },
    };
  }

  if (commandKind === "EvaluateReview") {
    return {
      csrfToken,
      payload: {
        ...base,
        reviewId: readStringField(formData, "reviewId"),
        expectedReviewVersion: readIntField(formData, "expectedReviewVersion"),
        expectedDecisionSetVersion: readIntField(formData, "expectedDecisionSetVersion"),
        expectedBlockerSetVersion: readIntField(formData, "expectedBlockerSetVersion"),
        expectedOverrideSetVersion: readIntField(formData, "expectedOverrideSetVersion"),
      },
    };
  }

  if (commandKind === "OverrideSoftBlocker") {
    return {
      csrfToken,
      payload: {
        ...base,
        reviewId: readStringField(formData, "reviewId"),
        blockerRecordId: readStringField(formData, "blockerRecordId"),
        blockerOccurrenceId: readStringField(formData, "blockerOccurrenceId"),
        expectedOpenBlockerRecordFingerprint: readStringField(
          formData,
          "expectedOpenBlockerRecordFingerprint",
        ),
        blockerCode: readStringField(formData, "blockerCode"),
        reasonCode: readStringField(formData, "reasonCode"),
        note: readStringField(formData, "note"),
        visiblePublicationNote: readStringField(formData, "visiblePublicationNote"),
        delegationIdOrNull: readOptionalStringField(formData, "delegationIdOrNull"),
        expectedReviewVersion: readIntField(formData, "expectedReviewVersion"),
        expectedBlockerSetVersion: readIntField(formData, "expectedBlockerSetVersion"),
        expectedOverrideSetVersion: readIntField(formData, "expectedOverrideSetVersion"),
      },
    };
  }

  if (commandKind === "RejectReview") {
    return {
      csrfToken,
      payload: {
        ...base,
        reviewId: readStringField(formData, "reviewId"),
        reasonCode: readStringField(formData, "reasonCode"),
        noteOrNull: readOptionalStringField(formData, "noteOrNull"),
        expectedReviewVersion: readIntField(formData, "expectedReviewVersion"),
      },
    };
  }

  if (commandKind === "ApproveInternalPublication") {
    return {
      csrfToken,
      payload: {
        ...base,
        reviewId: readStringField(formData, "reviewId"),
        expectedReviewVersion: readIntField(formData, "expectedReviewVersion"),
        expectedDecisionSetVersion: readIntField(formData, "expectedDecisionSetVersion"),
        expectedBlockerSetVersion: readIntField(formData, "expectedBlockerSetVersion"),
        expectedOverrideSetVersion: readIntField(formData, "expectedOverrideSetVersion"),
        expectedPointerVersion: readIntField(formData, "expectedPointerVersion"),
        delegationIdOrNull: readOptionalStringField(formData, "delegationIdOrNull"),
      },
    };
  }

  return { csrfToken, payload: base };
}

export function restoreConflictFocus(doc: Document): boolean {
  let targetFieldKey: string;
  try {
    targetFieldKey = globalThis.sessionStorage.getItem(M06_CONFLICT_FOCUS_STORAGE_KEY) ?? "";
    if (targetFieldKey.length > 0) {
      globalThis.sessionStorage.removeItem(M06_CONFLICT_FOCUS_STORAGE_KEY);
    }
  } catch {
    targetFieldKey = "";
  }

  if (targetFieldKey.length === 0) {
    const inspector = doc.getElementById("inspector-pane");
    targetFieldKey = inspector?.dataset.conflictField ?? "";
  }
  if (targetFieldKey.length === 0) {
    return false;
  }

  const cards = doc.querySelectorAll<HTMLElement>("[data-field-key]");
  for (const card of cards) {
    if (card.dataset.fieldKey === targetFieldKey) {
      card.focus();
      return true;
    }
  }

  const fallback = doc.getElementById("inspector-pane");
  if (fallback !== null) {
    fallback.focus();
    return true;
  }
  return false;
}

export function initEditorialProgressiveEnhancement(doc: Document): void {
  restoreConflictFocus(doc);

  const liveRegion = doc.getElementById("editorial-live-status");
  const announce = (message: string, assertive = false): void => {
    if (liveRegion === null) return;
    liveRegion.setAttribute("role", assertive ? "alert" : "status");
    liveRegion.setAttribute("aria-live", assertive ? "assertive" : "polite");
    liveRegion.textContent = message;
  };

  const forms = doc.querySelectorAll<HTMLFormElement>("form[data-m06-command-form]");
  for (const form of forms) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void (async () => {
        try {
          const { csrfToken, payload } = await buildCommandPayloadFromForm(form);
          announce("Submitting editorial command...");
          const response = await globalThis.fetch(form.action, {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              [M06_CSRF_HEADER_NAME]: csrfToken,
            },
            body: JSON.stringify(payload),
          });
          const body = (await response.json()) as ProgressiveCommandOutcomeV1;
          if (
            body.kind === "CONFLICT" &&
            (body.code === "REVIEW_CONFLICT" || body.code === "FIELD_CONFLICT")
          ) {
            const affectedField = form.dataset.fieldKey ?? "";
            if (affectedField.length > 0) {
              try {
                globalThis.sessionStorage.setItem(M06_CONFLICT_FOCUS_STORAGE_KEY, affectedField);
              } catch {
                // Storage unavailable; URL query fallback still applies.
              }
            }
            announce(`Conflict detected (${body.code}). Reloading latest server state.`, true);
            globalThis.location.reload();
            return;
          }
          if (body.kind === "ACCEPTED") {
            announce("Action accepted. Refreshing canonical server view.");
            globalThis.location.reload();
            return;
          }
          announce(`Action rejected: ${body.code ?? String(response.status)}.`, true);
        } catch {
          announce("Network or parsing error while submitting editorial command.", true);
        }
      })();
    });
  }

  const paginateLinks = doc.querySelectorAll<HTMLAnchorElement>("a[data-m06-source-paginate]");
  for (const link of paginateLinks) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      void (async () => {
        try {
          const response = await globalThis.fetch(link.href, {
            method: "GET",
            credentials: "same-origin",
            headers: { Accept: "application/json" },
          });
          if (!response.ok) {
            announce("Unable to load next source window.", true);
            return;
          }
          const data = (await response.json()) as {
            readonly text?: string;
            readonly nextCursorOrNull?: string | null;
          };
          const viewer = doc.querySelector<HTMLElement>('[data-m06-source-viewer="plain-text"]');
          if (viewer !== null && typeof data.text === "string") {
            viewer.textContent = data.text;
            announce("Loaded next plain-text source window.");
          }
          if (typeof data.nextCursorOrNull === "string" && data.nextCursorOrNull.length > 0) {
            const url = new URL(link.href, globalThis.location.origin);
            url.searchParams.set("cursor", data.nextCursorOrNull);
            link.href = `${url.pathname}${url.search}`;
            link.dataset.sourceCursor = data.nextCursorOrNull;
          } else {
            link.remove();
          }
        } catch {
          announce("Error loading source pagination window.", true);
        }
      })();
    });
  }

  const lists = doc.querySelectorAll<HTMLElement>("[data-m06-keyboard-list]");
  for (const list of lists) {
    list.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const focusables = Array.from(
        list.querySelectorAll<HTMLElement>("a[href], button:not(:disabled)"),
      );
      const currentIndex = focusables.indexOf(doc.activeElement as HTMLElement);
      if (currentIndex < 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = focusables[(currentIndex + delta + focusables.length) % focusables.length];
      next?.focus();
    });
  }
}

/**
 * Self-contained browser progressive-enhancement script (<5 KiB UTF-8) served
 * by apps/editorial at /assets/editorial-client.js under strict CSP script-src 'self'.
 * Uses textContent ONLY — never HTML sinks or dynamic evaluation.
 */
export const PROGRESSIVE_CLIENT_SCRIPT = [
  '(()=>{"use strict";',
  `const K="${M06_CONFLICT_FOCUS_STORAGE_KEY}",H="${M06_CSRF_HEADER_NAME}",d=document,q=s=>d.querySelectorAll(s);`,
  'const r16=()=>{const b=new Uint8Array(16);crypto.getRandomValues(b);return Array.from(b,v=>v.toString(16).padStart(2,"0")).join("")};',
  'const cj=v=>v===null||typeof v!=="object"?JSON.stringify(v):Array.isArray(v)?"["+v.map(cj).join(",")+"]":"{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+cj(v[k])).join(",")+"}";',
  'const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");',
  'const live=d.getElementById("editorial-live-status"),say=(m,a)=>{if(!live)return;live.setAttribute("role",a?"alert":"status");live.setAttribute("aria-live",a?"assertive":"polite");live.textContent=m};',
  '(()=>{let fk="";try{fk=sessionStorage.getItem(K)||"";if(fk)sessionStorage.removeItem(K)}catch{}const ins=d.getElementById("inspector-pane");if(!fk&&ins)fk=ins.dataset.conflictField||"";if(!fk)return;for(const el of q("[data-field-key]"))if(el.dataset.fieldKey===fk){el.focus();return}if(ins)ins.focus()})();',
  'const gs=(fd,n)=>{const v=fd.get(n);return typeof v==="string"?v:""},gn=(fd,n)=>Number.parseInt(gs(fd,n),10),go=(fd,n)=>{const v=gs(fd,n).trim();return v.length?v:null},sp=s=>s?s.split(" "):[];',
  'const M={RecordFieldDecision:["reviewId fieldKey decision reasonCode","noteOrNull","expectedReviewVersion expectedDecisionSetVersion expectedFieldVersion"],AddReviewerNote:["reviewId body","scopeFieldKeyOrNull scopeBlockerIdOrNull","expectedReviewVersion expectedNoteSetVersion"],EvaluateReview:["reviewId","","expectedReviewVersion expectedDecisionSetVersion expectedBlockerSetVersion expectedOverrideSetVersion"],OverrideSoftBlocker:["reviewId blockerRecordId blockerOccurrenceId expectedOpenBlockerRecordFingerprint blockerCode reasonCode note visiblePublicationNote","delegationIdOrNull","expectedReviewVersion expectedBlockerSetVersion expectedOverrideSetVersion"],RejectReview:["reviewId reasonCode","noteOrNull","expectedReviewVersion"],ApproveInternalPublication:["reviewId","delegationIdOrNull","expectedReviewVersion expectedDecisionSetVersion expectedBlockerSetVersion expectedOverrideSetVersion expectedPointerVersion"]};',
  'const build=async f=>{const k=f.dataset.m06CommandForm||"",fd=new FormData(f),t=f.dataset.csrfToken||gs(fd,"csrfToken");if(k==="logout")return{t,p:{}};const p={schemaVersion:"M06_COMMAND_V1",commandKind:k,requestId:"req_"+r16(),idempotencyKey:"ui-"+k+"-"+r16()},sp3=M[k];if(sp3){for(const s of sp(sp3[0]))p[s]=gs(fd,s);for(const o of sp(sp3[1]))p[o]=go(fd,o);for(const n of sp(sp3[2]))p[n]=gn(fd,n)}if(k==="RecordFieldDecision"){let rep=null;if(p.decision==="EDIT"){const s=new Set();for(const v of fd.getAll("selectedAtomIds"))if(typeof v==="string"&&v)s.add(v);for(const v of fd.getAll("requiredAtomIds"))if(typeof v==="string"&&v)s.add(v);const ord=Array.from(s).sort((a,c)=>(gn(fd,"atomOrder:"+a)||999)-(gn(fd,"atomOrder:"+c)||999)),jl=gs(fd,"joinLiteralOrNull"),pre={schemaVersion:"M06_EDIT_PROGRAM_V1",fieldKey:p.fieldKey,selectedAtomIds:ord,joinLiteralOrNull:ord.length<=1||!jl.length?null:jl};rep={...pre,programFingerprint:await sha(cj(pre))}}p.replacementOrNull=rep}return{t,p}};',
  'for(const f of q("form[data-m06-command-form]"))f.addEventListener("submit",e=>{e.preventDefault();build(f).then(({t,p})=>{say("Submitting editorial command...",false);return fetch(f.action,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json",[H]:t},body:JSON.stringify(p)})}).then(r=>r.json().then(j=>({r,j}))).then(({r,j})=>{if(j.kind==="CONFLICT"&&(j.code==="REVIEW_CONFLICT"||j.code==="FIELD_CONFLICT")){const fk=f.dataset.fieldKey||"";if(fk){try{sessionStorage.setItem(K,fk)}catch{}}say("Conflict ("+j.code+"). Reloading.",true);location.reload();return}if(j.kind==="ACCEPTED"){say("Accepted. Refreshing view.",false);location.reload();return}say("Rejected: "+(j.code||String(r.status))+".",true)}).catch(()=>say("Command request failed.",true))});',
  'for(const a of q("a[data-m06-source-paginate]"))a.addEventListener("click",e=>{e.preventDefault();fetch(a.href,{method:"GET",credentials:"same-origin",headers:{Accept:"application/json"}}).then(r=>r.ok?r.json():null).then(j=>{if(!j){say("Unable to load source window.",true);return}const v=d.querySelector(\'[data-m06-source-viewer="plain-text"]\');if(v&&typeof j.text==="string"){v.textContent=j.text;say("Loaded next source window.",false)}if(typeof j.nextCursorOrNull==="string"&&j.nextCursorOrNull){const u=new URL(a.href,location.origin);u.searchParams.set("cursor",j.nextCursorOrNull);a.href=u.pathname+u.search;a.dataset.sourceCursor=j.nextCursorOrNull}else a.remove()}).catch(()=>say("Pagination error.",true))});',
  'for(const l of q("[data-m06-keyboard-list]"))l.addEventListener("keydown",e=>{if(e.key!=="ArrowDown"&&e.key!=="ArrowUp")return;const it=Array.from(l.querySelectorAll("a[href],button:not(:disabled)")),i=it.indexOf(d.activeElement);if(i<0)return;e.preventDefault();const n=it[(i+(e.key==="ArrowDown"?1:-1)+it.length)%it.length];if(n)n.focus()});',
  "})();",
].join("\n");

export function computeProgressiveClientScriptByteLength(): number {
  return new TextEncoder().encode(PROGRESSIVE_CLIENT_SCRIPT).byteLength;
}
