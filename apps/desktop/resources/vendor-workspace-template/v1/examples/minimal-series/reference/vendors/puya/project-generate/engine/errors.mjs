export class ProjectGenerateError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'ProjectGenerateError'
    this.code = code
    this.status = details.status ?? code
    this.field = details.field
    this.details = details
  }
}

export function fail(code, message, details) {
  throw new ProjectGenerateError(code, message, details)
}

export function isProjectGenerateError(error) {
  return error instanceof ProjectGenerateError
}
