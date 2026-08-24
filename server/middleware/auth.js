const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../config');

function authenticateToken(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ message: 'Authentication token required.' });
  jwt.verify(token, jwtSecret, (error, payload) => {
    if (error) return res.status(403).json({ message: 'Invalid or expired session. Please log in again.' });
    req.user = payload;
    next();
  });
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) return res.status(403).json({ message: 'You do not have access to this resource.' });
    next();
  };
}

module.exports = { authenticateToken, requireRole };
