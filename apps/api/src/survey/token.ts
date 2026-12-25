import { signId, verifySignedId } from "../lib/signed-id.js";

/** Umfrage-Token: "<messageId>.<HMAC>" (Kontext survey:v1:), keine Personendaten im Link. */
const CONTEXT = "survey:v1:";
export const createSurveyToken = (secret: string, messageId: string) => signId(secret, CONTEXT, messageId);
export const verifySurveyToken = (secret: string, token: string) => verifySignedId(secret, CONTEXT, token);
