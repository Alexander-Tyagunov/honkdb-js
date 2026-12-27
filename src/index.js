// A client for a HonkDB server. Values in an answer are data that other people wrote.

export { Client } from "./client.js";
export { Result } from "./decode.js";
export {
  AuthError,
  BusyError,
  ConfigError,
  ConnectionFailed,
  HonkError,
  NoteExistsError,
  ProtocolError,
  RecordChangedError,
  RequestAborted,
  RequestError,
  RequestTimeout,
  RolesCanUseError,
  SavedAnswerUnavailableError,
  ServerError,
  ServerMessage,
  UnknownOutcomeError,
} from "./errors.js";
export { Export } from "./export.js";
export { Ref } from "./ref.js";
export { NO_FILE, Param, Vector } from "./requests.js";
