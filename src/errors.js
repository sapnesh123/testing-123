class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

const invalidInput = (message) => new ApiError(400, 'INVALID_INPUT', message);

module.exports = { ApiError, invalidInput };
