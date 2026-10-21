import { EventEmitter } from "node:events";

export type HubEvent =
  | { type: "token"; value: string }
  | { type: "tool"; name: string; args: Record<string, unknown> }
  | { type: "error"; message: string };

export class HubEvents extends EventEmitter {
  emitEvent(event: HubEvent): void {
    this.emit("event", event);
    this.emit(event.type, event);
  }
}

export const hubEvents = new HubEvents();
