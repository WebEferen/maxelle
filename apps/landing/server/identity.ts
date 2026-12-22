import { jwtVerify, type JWTVerifyGetKey } from 'jose';
import { cloud } from '../../../packages/sync/cloud.ts';
import { ServiceError } from '../../../packages/sync/service.ts';

/** Accepts the access token of the desktop or phone app, or a session that began on this website. */
export async function userOf(authorization: string | null, keys: JWTVerifyGetKey): Promise<string> {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? '')?.[1];
  if (token) {
    const verified = await jwtVerify(token, keys, {
      issuer: cloud.issuer,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp'],
    }).catch(() => undefined);
    const claims = verified?.payload;
    if (
      claims?.sub &&
      (claims.client_id === cloud.desktopClient ||
        (cloud.mobileClient !== '' && claims.client_id === cloud.mobileClient) ||
        (claims.client_id === undefined && claims.azp === cloud.origin))
    )
      return claims.sub;
  }
  throw new ServiceError(401, 'Sign in again.');
}
