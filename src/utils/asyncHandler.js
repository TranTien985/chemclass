/**
 * Bọc route handler async để Express 4 tự chuyển lỗi Promise bị reject về error middleware.
 */
function asyncHandler(fn) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = asyncHandler;
