/** A problem the person using the site can do something about; its message is shown to them. */
export class UserError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const tooLarge = (max: number) =>
  new UserError(413, `The file is larger than the ${Math.round(max / 1048576)} MB limit. Raise MAX_UPLOAD_MB in .env to allow it.`);
