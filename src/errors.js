// Error cuyo mensaje se puede enseñar tal cual a quien usa la app.
export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
