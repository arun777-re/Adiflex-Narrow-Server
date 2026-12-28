
const cache = new Map();

const DEFAULT_CACHE_TTL = 12 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

export const setCache = (key, data, ttl = DEFAULT_CACHE_TTL) => {
  // Prevent unlimited cache growth
  if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }

  cache.set(key, {
    data,
    timestamp: Date.now(),
    ttl,
  });
};

export const getFromCache = (key) => {
  const cached = cache.get(key);

  if (!cached) return null;

  if (Date.now() - cached.timestamp < cached.ttl) {
    return cached.data;
  }

  cache.delete(key);
  return null;
};

// Clear one key, or entire cache
export const clearCache = (key = null) => {
  if (key) {
    cache.delete(key);
  } else {
    cache.clear();
  }
};

export const clearCacheByPrefix =(prefix)=>{
  for(const key of cache.keys()){
if(key.startsWith(prefix)){
  cache.delete(key);
}
  }
}
