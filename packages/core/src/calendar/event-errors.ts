import { MosaicError } from '../errors';

// An event's fields as the User gives them (UC-41 step 1, FR-CA-02), checked before it is saved (step 2): each refusal
// names the field it is about, so the app says it under that field and the CLI says why (AF-01).

/** The fields of an event a refusal can be about. */
export type EventField = 'title' | 'date' | 'start' | 'end' | 'place' | 'notes' | 'reminders' | 'repeat';

/** An event's field was refused: `field` says which. */
export class EventFieldError extends MosaicError {
  constructor(
    code: string,
    message: string,
    readonly field: EventField,
  ) {
    super(code, message);
  }
}
