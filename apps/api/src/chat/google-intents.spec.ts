import {
  calendarListArgsFromQuery,
  extractDriveTitle,
  extractEmailAddress,
  isGmailSearchIntent,
  isGmailSendIntent,
  isGmailTrashIntent,
  isGoogleCalendarCreateIntent,
  isGoogleCalendarDeleteIntent,
  isGoogleCalendarListIntent,
  isGoogleDeterministicMutationIntent,
  isGoogleDriveDeleteIntent,
  isGoogleDriveUpdateIntent,
  isGoogleDriveWriteIntent,
  toGmailSearchQuery,
} from './google-intents';

describe('google intents (natural language)', () => {
  it('detects Drive create variants', () => {
    expect(
      isGoogleDriveWriteIntent('make a google doc about our roadmap'),
    ).toBe(true);
    expect(
      isGoogleDriveWriteIntent('draft a new document titled "Q1 plan"'),
    ).toBe(true);
    expect(isGoogleDriveWriteIntent("what's in my drive?")).toBe(false);
  });

  it('detects Drive delete without requiring perfect phrasing', () => {
    expect(isGoogleDriveDeleteIntent('trash that file')).toBe(true);
    expect(isGoogleDriveDeleteIntent('get rid of this document')).toBe(true);
    expect(isGoogleDriveDeleteIntent('delete this google doc Hello')).toBe(
      true,
    );
  });

  it('does not treat GitHub repo deletes as Drive deletes', () => {
    expect(isGoogleDriveDeleteIntent('MytestGithub remove this repo')).toBe(
      false,
    );
    expect(
      isGoogleDriveDeleteIntent('delete the MytestGithub repository'),
    ).toBe(false);
    expect(isGoogleDriveDeleteIntent('remove my github repo')).toBe(false);
    expect(
      isGoogleDriveDeleteIntent(
        'please delete it',
        'A repository named CreatedByPromplex already exists on this GitHub account.',
      ),
    ).toBe(false);
    expect(isGoogleDriveDeleteIntent('please delete it')).toBe(true);
  });

  it('detects Drive update intents', () => {
    expect(isGoogleDriveUpdateIntent('edit that google doc')).toBe(true);
    expect(isGoogleDriveUpdateIntent('add a paragraph to the document')).toBe(
      true,
    );
    expect(isGoogleDriveUpdateIntent('create a new doc')).toBe(false);
  });

  it('detects Gmail browse variants', () => {
    expect(isGmailSearchIntent('any unread?')).toBe(true);
    expect(isGmailSearchIntent('what did Sarah email me')).toBe(true);
    expect(isGmailSearchIntent('check my inbox')).toBe(true);
    expect(isGmailSearchIntent('send an email to a@b.com')).toBe(false);
  });

  it('detects Gmail send intents', () => {
    expect(isGmailSendIntent('send an email to a@b.com about lunch')).toBe(
      true,
    );
    expect(isGmailSendIntent('compose a mail to bob@x.com')).toBe(true);
    expect(isGmailSendIntent('check my inbox')).toBe(false);
  });

  it('does not treat Drive deletes as Gmail trash', () => {
    expect(isGmailTrashIntent('delete this google doc')).toBe(false);
    expect(isGmailTrashIntent('trash that email')).toBe(true);
  });

  it('detects Calendar list without saying calendar', () => {
    expect(isGoogleCalendarListIntent('meetings tomorrow')).toBe(true);
    expect(isGoogleCalendarListIntent('am I free Friday')).toBe(true);
    expect(isGoogleCalendarListIntent('do I have any meetings today')).toBe(
      true,
    );
    expect(
      isGoogleCalendarListIntent('schedule a meeting tomorrow at 3'),
    ).toBe(false);
  });

  it('detects Calendar create/delete', () => {
    expect(
      isGoogleCalendarCreateIntent('book a meeting with Sam tomorrow at 2pm'),
    ).toBe(true);
    expect(isGoogleCalendarDeleteIntent('cancel my standup meeting')).toBe(
      true,
    );
    expect(isGoogleCalendarDeleteIntent('delete this document')).toBe(false);
  });

  it('marks mutations as deterministic', () => {
    expect(
      isGoogleDeterministicMutationIntent('create a google doc about cats'),
    ).toBe(true);
    expect(
      isGoogleDeterministicMutationIntent('send email to a@b.com saying hi'),
    ).toBe(true);
    expect(isGoogleDeterministicMutationIntent('what is in my drive')).toBe(
      false,
    );
  });

  it('normalizes Gmail search queries', () => {
    expect(toGmailSearchQuery('any unread mail?')).toBe('is:unread');
    expect(toGmailSearchQuery('emails from alice@x.com')).toContain('from:');
    expect(toGmailSearchQuery('check my inbox')).toBe('in:inbox');
  });

  it('builds calendar windows for today/tomorrow', () => {
    const today = calendarListArgsFromQuery('meetings today');
    expect(today.timeMin).toBeTruthy();
    expect(today.timeMax).toBeTruthy();
    const tomorrow = calendarListArgsFromQuery('what is on tomorrow');
    expect(tomorrow.timeMin).toBeTruthy();
  });

  it('extracts titles and emails', () => {
    expect(
      extractDriveTitle('delete this google doc What I Can Do with Google Drive'),
    ).toBe('What I Can Do with Google Drive');
    expect(extractEmailAddress('send to alice@example.com please')).toBe(
      'alice@example.com',
    );
  });
});
