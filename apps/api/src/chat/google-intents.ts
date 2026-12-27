/**
 * Natural-language intent helpers for live Google connectors.
 * Keep these permissive so casual prompts still trigger the right tools.
 */

export function isGoogleDriveWriteIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (isGoogleDriveDeleteIntent(q) || isGoogleDriveUpdateIntent(q)) return false;
  const wantsCreate =
    /\b(create|make|write|draft|start|prepare|generate|put|save)\b/.test(q) ||
    /\bnew\s+(google\s+)?(doc|document|file|sheet|spreadsheet|slides?|presentation)\b/.test(
      q,
    ) ||
    /\b(google\s+)?(doc|document)\s+(about|on|titled|called|named)\b/.test(q);
  const wantsArtifact =
    /\b(google\s*)?(doc|document|file|sheet|spreadsheet|slides?|presentation)\b/.test(
      q,
    ) || /\bin\s+(my\s+)?(google\s+)?drive\b/.test(q);
  return wantsCreate && wantsArtifact;
}

export function isGoogleDriveUpdateIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (isGoogleDriveDeleteIntent(q)) return false;
  const wantsEdit =
    /\b(update|edit|revise|rewrite|append|add\s+to|change|rename)\b/.test(q) ||
    /\badd\s+(a\s+)?(paragraph|section|heading|note)\b/.test(q);
  const driveArtifact =
    /\b(google\s*)?(doc|document|file|sheet|spreadsheet|slides?)\b/.test(q);
  if (
    /\b(github|repositor(?:y|ies)|repos?)\b/.test(q) &&
    !driveArtifact
  ) {
    return false;
  }
  const wantsArtifact = driveArtifact || /\b(this|that|it)\b/.test(q);
  return wantsEdit && wantsArtifact;
}

export function isGoogleDriveDeleteIntent(
  query: string,
  recentText = '',
): boolean {
  const q = query.toLowerCase();
  const wantsDelete =
    /\bdelet(?:e|es|ed|ing)\b/.test(q) ||
    /\b(remove|removing|trash|trashed|bin)\b/.test(q) ||
    /\bget rid of\b/.test(q) ||
    /\bthrow\s+away\b/.test(q);
  if (!wantsDelete) return false;

  const driveArtifact =
    /\b(drive|docs?|documents?|file|folder|sheet|spreadsheet|slides?)\b/.test(
      q,
    );
  // "remove this repo" / "delete MytestGithub repository" is GitHub, not Drive.
  if (
    /\b(github|repositor(?:y|ies)|repos?)\b/.test(q) &&
    !driveArtifact
  ) {
    return false;
  }
  if (
    !driveArtifact &&
    recentText &&
    (/\b(github|repositor(?:y|ies)|repos?)\b/i.test(recentText) ||
      /github\.com\//i.test(recentText)) &&
    !/\b(google\s+drive|in\s+(my\s+)?drive|google\s+docs?|gmail|calendar)\b/i.test(
      recentText,
    )
  ) {
    return false;
  }

  return driveArtifact || /\b(this|that|it)\b/.test(q) || /\bnow\b/.test(q);
}

export function isGmailSearchIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (isGmailSendIntent(q) || isGmailTrashIntent(q)) return false;
  return (
    /\bgmail\b/.test(q) ||
    /\b(my\s+)?(e-?mails?|inbox|mails?)\b/.test(q) ||
    /\b(e-?mailed|mailed)\b/.test(q) ||
    /\bunread\b/.test(q) ||
    /\b(messages?)\s+(from|about|in)\b/.test(q) ||
    /\b(from|subject):\s*\S+/.test(q) ||
    /\bcheck\s+(my\s+)?(mail|inbox|email)\b/.test(q) ||
    /\bany\s+(new\s+)?(mail|email|messages?)\b/.test(q)
  );
}

export function isGmailSendIntent(query: string): boolean {
  const q = query.toLowerCase();
  return (
    /\bsend\s+(an?\s+)?(e-?mail|mail|message)\b/.test(q) ||
    /\b(e-?mail|mail)\s+.+\bto\b/.test(q) ||
    /\bcompose\s+(an?\s+)?(e-?mail|mail|message)\b/.test(q) ||
    /\breply\s+to\b/.test(q) ||
    /\bforward\s+(this|that|the)\b/.test(q) ||
    (/\bsend\b/.test(q) && /\b(e-?mail|mail)\b/.test(q))
  );
}

export function isGmailTrashIntent(query: string): boolean {
  const q = query.toLowerCase();
  // Require mail vocabulary so Drive "delete this doc" does not route here.
  if (/\b(doc|document|file|folder|drive|sheet|spreadsheet|slides?)\b/.test(q)) {
    return false;
  }
  const wantsDelete =
    /\bdelet(?:e|es|ed|ing)\b/.test(q) ||
    /\b(trash|trashed|archive|remove)\b/.test(q);
  if (!wantsDelete) return false;
  return /\b(e-?mail|mail|message|thread|gmail)\b/.test(q);
}

export function isGoogleCalendarListIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (
    isGoogleCalendarCreateIntent(q) ||
    isGoogleCalendarDeleteIntent(q) ||
    isGoogleCalendarUpdateIntent(q)
  ) {
    return false;
  }
  return (
    /\b(google\s*)?calendar\b/.test(q) ||
    /\b(my\s+)?(agenda|schedule)\b/.test(q) ||
    /\bupcoming\s+(events?|meetings?)\b/.test(q) ||
    /\bwhat('?s| is)\s+(in|on)\s+(my\s+)?(calendar|agenda|schedule)\b/.test(
      q,
    ) ||
    /\bwhats\s+(in|on)\s+(my\s+)?(calendar|agenda|schedule)\b/.test(q) ||
    /\b(meetings?|appointments?|events?)\s+(today|tomorrow|this\s+week|next\s+week)\b/.test(
      q,
    ) ||
    /\b(today|tomorrow|this\s+week|next\s+week)\b.*\b(meetings?|events?|calendar|agenda|schedule)\b/.test(
      q,
    ) ||
    /\bam i free\b/.test(q) ||
    /\b(what('?s| is)\s+)?(on\s+)?(my\s+)?plate\s+(today|tomorrow)\b/.test(q) ||
    /\bdo i have\s+(any\s+)?(meetings?|events?)\b/.test(q)
  );
}

export function isGoogleCalendarCreateIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (isGoogleCalendarDeleteIntent(q)) return false;
  const wantsCreate =
    /\b(schedule|book|create|add|set\s+up|put|make)\b/.test(q) ||
    /\bnew\s+(meeting|event|appointment|call)\b/.test(q);
  const wantsEvent =
    /\b(meeting|event|appointment|call|sync|standup|interview)\b/.test(q) ||
    /\bon\s+(my\s+)?calendar\b/.test(q);
  return wantsCreate && wantsEvent;
}

export function isGoogleCalendarUpdateIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (isGoogleCalendarDeleteIntent(q)) return false;
  const wantsEdit =
    /\b(reschedule|move|update|change|rename|edit)\b/.test(q);
  const wantsEvent =
    /\b(meeting|event|appointment|call|calendar)\b/.test(q) ||
    /\b(this|that|it)\b/.test(q);
  return wantsEdit && wantsEvent;
}

export function isGoogleCalendarDeleteIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (/\b(doc|document|file|folder|drive|e-?mail|mail|gmail)\b/.test(q)) {
    return false;
  }
  const wantsDelete =
    /\b(cancel|cancelling|canceled|cancelled)\b/.test(q) ||
    /\bdelet(?:e|es|ed|ing)\b/.test(q) ||
    /\b(remove|removing)\b/.test(q);
  if (!wantsDelete) return false;
  return /\b(meeting|event|appointment|call|calendar)\b/.test(q);
}

/** Mutations that should skip the native tool loop (reasoning models break tools). */
export function isGoogleDeterministicMutationIntent(
  query: string,
  recentText = '',
): boolean {
  return (
    isGoogleDriveWriteIntent(query) ||
    isGoogleDriveDeleteIntent(query, recentText) ||
    isGoogleDriveUpdateIntent(query) ||
    isGmailSendIntent(query) ||
    isGmailTrashIntent(query) ||
    isGoogleCalendarCreateIntent(query) ||
    isGoogleCalendarDeleteIntent(query)
  );
}

export function shouldSkipLibrarySearchForGoogle(query: string): boolean {
  return (
    isGoogleDeterministicMutationIntent(query) ||
    isGmailSearchIntent(query) ||
    isGoogleCalendarListIntent(query)
  );
}

/** Turn casual email prompts into a Gmail search query. */
export function toGmailSearchQuery(query: string): string {
  const q = query.trim();
  const lower = q.toLowerCase();
  if (/\bunread\b/.test(lower)) return 'is:unread';
  if (/\binbox\b/.test(lower) && !/\bfrom\b/.test(lower)) return 'in:inbox';

  const from =
    q.match(/\bfrom\s+([^\s,?]+@[^\s,?]+)/i)?.[1] ||
    q.match(/\bfrom\s+["']?([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})["']?/i)?.[1] ||
    q.match(/\b(?:email|mail|message|messages)\s+from\s+([a-z0-9._\-+@]+)/i)?.[1];
  if (from) return `from:${from}`;

  const subject = q.match(/\bsubject\s*[:=]\s*["']?([^"'\n]+)["']?/i)?.[1];
  if (subject) return `subject:(${subject.trim()})`;

  if (/^(check|show|list|open|read)\b/i.test(lower) || lower.length > 120) {
    return 'in:inbox newer_than:14d';
  }
  return q.slice(0, 200);
}

export function calendarListArgsFromQuery(query: string): {
  timeMin?: string;
  timeMax?: string;
  query?: string;
} {
  const lower = query.toLowerCase();
  const now = new Date();
  const startOfDay = (d: Date) => {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
  };
  const addDays = (d: Date, n: number) => {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  };

  if (/\btoday\b/.test(lower)) {
    const start = startOfDay(now);
    return {
      timeMin: start.toISOString(),
      timeMax: addDays(start, 1).toISOString(),
    };
  }
  if (/\btomorrow\b/.test(lower)) {
    const start = startOfDay(addDays(now, 1));
    return {
      timeMin: start.toISOString(),
      timeMax: addDays(start, 1).toISOString(),
    };
  }
  if (/\bthis\s+week\b/.test(lower)) {
    return {
      timeMin: now.toISOString(),
      timeMax: addDays(now, 7).toISOString(),
    };
  }
  if (/\bnext\s+week\b/.test(lower)) {
    const start = addDays(now, 7);
    return {
      timeMin: start.toISOString(),
      timeMax: addDays(start, 7).toISOString(),
    };
  }

  // Strip filler words for Calendar `q` when looking for a named event.
  const cleaned = query
    .replace(
      /\b(what('?s| is)|show|list|check|my|the|on|calendar|agenda|schedule|upcoming|events?|meetings?)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 3 ? { query: cleaned.slice(0, 120) } : {};
}

export function extractEmailAddress(query: string): string | null {
  return (
    query.match(
      /\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i,
    )?.[1] ?? null
  );
}

export function extractDriveTitle(query: string): string | null {
  return (
    query.match(/titled\s+"([^"]+)"/i)?.[1] ||
    query.match(/titled\s+'([^']+)'/i)?.[1] ||
    query.match(/called\s+"([^"]+)"/i)?.[1] ||
    query.match(/named\s+"([^"]+)"/i)?.[1] ||
    query.match(/"([^"]{2,120})"/)?.[1] ||
    query.match(/'([^']{2,120})'/)?.[1] ||
    query.match(
      /\b(?:google\s+)?(?:doc|document|file)\s+(?:about|on|for)\s+(.+)$/i,
    )?.[1]?.trim() ||
    query.match(/\b(?:google\s+)?(?:doc|document|file)\s+(.+)$/i)?.[1]?.trim() ||
    null
  );
}
