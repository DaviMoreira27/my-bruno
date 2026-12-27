const axios = require('axios');
const { describeOutgoingRequest } = require('@usebruno/requests').scripting;
const { cleanJson } = require('../../../../utils');
const { marshallToVm } = require('../../utils');

const methods = ['get', 'post', 'put', 'patch', 'delete'];

const buildAxiosErrorData = (err) => {
  return {
    message: err.message,
    code: err.code,
    isAxiosError: err.isAxiosError,
    ...(err.response && {
      response: {
        status: err.response.status,
        statusText: err.response.statusText,
        headers: err.response.headers,
        data: err.response.data
      }
    }),
    ...(err.config && {
      config: {
        url: err.config.url,
        method: err.config.method,
        headers: err.config.headers,
        data: err.config.data
      }
    })
  };
};

// axios(config), axios(url, config), axios.get(url, config) and axios.post(url, data, config)
const toRequestConfig = (method, args) => {
  if (!method) return typeof args[0] === 'string' ? { ...args[1], url: args[0] } : args[0];

  const [url, ...rest] = args;
  const hasBody = ['post', 'put', 'patch'].includes(method);
  return hasBody ? { ...rest[1], method, url, data: rest[0] } : { ...rest[0], method, url };
};

const addAxiosShimToContext = async (vm, { beforeSend } = {}) => {
  const confirm = async (method, args) => {
    if (beforeSend) await beforeSend(describeOutgoingRequest(toRequestConfig(method, args)));
  };

  methods?.forEach((method) => {
    const axiosHandle = vm.newFunction(method, (...args) => {
      const nativeArgs = args.map(vm.dump);
      const promise = vm.newPromise();
      confirm(method, nativeArgs)
        .then(() => axios[method](...nativeArgs))
        .then((response) => {
          const { status, headers, data } = response || {};
          promise.resolve(marshallToVm(cleanJson({ status, headers, data }), vm));
        })
        .catch((err) => {
          promise.reject(marshallToVm(cleanJson(buildAxiosErrorData(err)), vm));
        });
      promise.settled.then(vm.runtime.executePendingJobs);
      return promise.handle;
    });
    axiosHandle.consume((handle) => vm.setProp(vm.global, `__bruno__axios__${method}`, handle));
  });

  const axiosHandle = vm.newFunction('axios', (...args) => {
    const nativeArgs = args.map(vm.dump);
    const promise = vm.newPromise();
    confirm(null, nativeArgs)
      .then(() => axios(...nativeArgs))
      .then((response) => {
        const { status, headers, data } = response || {};
        promise.resolve(marshallToVm(cleanJson({ status, headers, data }), vm));
      })
      .catch((err) => {
        promise.reject(marshallToVm(cleanJson(buildAxiosErrorData(err)), vm));
      });
    promise.settled.then(vm.runtime.executePendingJobs);
    return promise.handle;
  });
  axiosHandle.consume((handle) => vm.setProp(vm.global, `__bruno__axios`, handle));

  vm.evalCode(
    `
        globalThis.axios = __bruno__axios;
        ${methods
          ?.map((method) => {
            return `globalThis.axios.${method} = __bruno__axios__${method};`;
          })
          ?.join('\n')}
        globalThis.requireObject = {
          ...globalThis.requireObject,
          axios: globalThis.axios,
        }
    `
  );
};

module.exports = addAxiosShimToContext;
