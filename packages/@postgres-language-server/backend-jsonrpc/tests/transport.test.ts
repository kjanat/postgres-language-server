import { describe, expect, it, mock } from "bun:test";

import { Transport } from "#transport";

function makeMessage(body: object): Buffer {
  const content = JSON.stringify(body);
  return Buffer.from(
    `Content-Length: ${content.length}\r\nContent-Type: application/vscode-jsonrpc;charset=utf-8\r\n\r\n${content}`,
  );
}

type OnData = (data: Buffer) => void;

const unregistered: OnData = () => {
  throw new Error("socket.on was never called");
};

function makeSocket() {
  let onData: OnData = unregistered;
  const socket = {
    on(event: string, fn: OnData) {
      expect(event).toBe("data");
      onData = fn;
    },
    write: mock(),
    destroy: mock(),
  };
  const dispatch: OnData = (data) => onData(data);
  return { socket, dispatch };
}

describe("Transport Layer", () => {
  it("should encode requests into the socket", async () => {
    const { socket, dispatch } = makeSocket();
    const transport = new Transport(socket);

    const result = transport.request("method", "params");

    expect(socket.write).toHaveBeenCalledWith(
      makeMessage({
        jsonrpc: "2.0",
        id: 0,
        method: "method",
        params: "params",
      }),
    );

    dispatch(
      makeMessage({
        jsonrpc: "2.0",
        id: 0,
        result: "result",
      }),
    );

    const response = await result;
    expect(response).toBe("result");

    transport.destroy();
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it("should throw on missing Content-Length headers", () => {
    const { socket, dispatch } = makeSocket();
    const transport = new Transport(socket);

    expect(() => dispatch(Buffer.from("\r\n"))).toThrowError(
      "incoming message from the remote workspace is missing the Content-Length header",
    );

    transport.destroy();
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it("should throw on missing colon token", () => {
    const { socket, dispatch } = makeSocket();
    const transport = new Transport(socket);

    expect(() => dispatch(Buffer.from("Content-Length\r\n"))).toThrowError(
      'could not find colon token in "Content-Length\r\n"',
    );

    transport.destroy();
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it("should throw on invalid Content-Type", () => {
    const { socket, dispatch } = makeSocket();
    const transport = new Transport(socket);

    expect(() => dispatch(Buffer.from("Content-Type: text/plain\r\n"))).toThrowError(
      'invalid value for Content-Type expected "application/vscode-jsonrpc", got "text/plain"',
    );

    transport.destroy();
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it("should throw on unknown request ID", () => {
    const { socket, dispatch } = makeSocket();
    const transport = new Transport(socket);

    expect(() => dispatch(makeMessage({ jsonrpc: "2.0", id: 0, result: "result" }))).toThrowError(
      "could not find any pending request matching RPC response ID 0",
    );

    transport.destroy();
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it("should throw on invalid messages", () => {
    const { socket, dispatch } = makeSocket();
    const transport = new Transport(socket);

    expect(() => dispatch(makeMessage({}))).toThrowError(
      'failed to deserialize incoming message from remote workspace, "{}" is not a valid JSON-RPC message body',
    );

    transport.destroy();
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });
});
