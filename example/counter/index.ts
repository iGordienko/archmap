// Author: Igor Gordienko
import { available } from "../stock";
import { price } from "../pricing";

export function quote(count: number, hours: number) {
  return available(count) ? price(hours) : null;
}
