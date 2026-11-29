// 统一的业务错误：code 供调用方判断，status 供 HTTP 层映射。
export class ServiceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const unauthorized = (m = '未登录或凭证无效') => new ServiceError('unauthorized', m, 401);
export const forbidden = (m = '没有执行该操作的权限') => new ServiceError('forbidden', m, 403);
export const notFound = (m = '对象不存在') => new ServiceError('not-found', m, 404);
export const invalid = (m = '请求内容不合法') => new ServiceError('invalid', m, 400);
export const denied = (m = '当前状态不允许该操作') => new ServiceError('denied', m, 409);
