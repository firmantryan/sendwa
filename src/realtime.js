// Jembatan Socket.IO: browser pelanggan bergabung ke room "user:<id>"
let io = null;

module.exports = {
  set(instance) { io = instance; },
  user(userId, event, data) {
    if (io && userId) io.to('user:' + userId).emit(event, data);
  },
};
